//! The SDK runtime: wraps a [`Connector`] and delivers all contract behaviour (MQTT,
//! scheduling, command routing, capability descriptor, health & link status) so protocol
//! modules stay tiny.

use crate::concurrency::Budgets;
use crate::config::{parse_duration, ConnectorConfig};
use crate::connector::{
    Access, Capabilities, ConfigError, CommandRequest, CommandResult, Connector, ConnectorError, LinkReport,
    LinkStatus, PointRef, SampleSink,
};
use crate::decode::{Endianness, WordOrder};
use crate::map::ValueMap;
use crate::measure::{Batcher, Message, Output};
use crate::model::{format_rfc3339_ms, DataType, Mode, Quality, Sample};
use crate::report::{Obs, ReportState};
use rumqttc::{AsyncClient, Event, LastWill, MqttOptions, Packet, QoS};
use std::collections::{BTreeSet, HashMap, HashSet};
use std::future::Future;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Arc;
use std::time::{Duration, Instant};
use time::OffsetDateTime;
use toml_edit::{ArrayOfTables, DocumentMut, InlineTable, Item, Table, Value as EditValue};
use tracing::{debug, error, info, warn};

type BoxError = Box<dyn std::error::Error + Send + Sync>;

/// Liveness marker for a connector's loop, shared with whoever supervises it.
///
/// The loop stamps it on every iteration; a supervisor that sees it go stale knows the loop is
/// wedged (a protocol call that never returns) and can cancel and restart the connector — the
/// loop itself cannot do that, since the hang is *inside* it. Monotonic: it measures elapsed
/// time from a shared start instant, so a wall-clock change cannot make a live loop look stuck.
#[derive(Clone, Debug)]
pub struct Progress(Arc<(Instant, AtomicU64)>);

impl Progress {
    pub fn new() -> Self {
        let progress = Progress(Arc::new((Instant::now(), AtomicU64::new(0))));
        progress.mark();
        progress
    }

    /// Record that the loop just made progress.
    pub fn mark(&self) {
        let elapsed = self.0 .0.elapsed().as_millis() as u64;
        self.0 .1.store(elapsed, Ordering::Relaxed);
    }

    /// How long since the last `mark()`.
    pub fn idle(&self) -> Duration {
        let now = self.0 .0.elapsed().as_millis() as u64;
        Duration::from_millis(now.saturating_sub(self.0 .1.load(Ordering::Relaxed)))
    }
}

impl Default for Progress {
    fn default() -> Self {
        Progress::new()
    }
}

/// Bounds the runtime puts on the protocol module. Carried to the few helpers that call it.
#[derive(Clone, Copy, Debug)]
struct Limits {
    /// Upper bound on one protocol-module call (`ConnectorSection::operation_timeout`).
    operation: Duration,
}

impl Limits {
    fn from_config(config: &ConnectorConfig) -> Self {
        let operation = parse_duration(&config.connector.operation_timeout)
            .filter(|d| !d.is_zero())
            .unwrap_or_else(|| {
                warn!(
                    "invalid connector.operation_timeout '{}'; using 30s",
                    config.connector.operation_timeout
                );
                Duration::from_secs(30)
            });
        Limits { operation }
    }
}

/// Run one protocol-module call under the runtime's operation bound.
///
/// A module that hangs instead of failing (a half-open socket answers nothing and never resets)
/// would otherwise block the connector's whole loop: no samples, no health, no link status, and
/// nothing logged, because every one of those is published from that loop. Turning the hang into
/// a transport error lets the existing degraded-link and reconnect-with-backoff handling run.
async fn bounded<T>(
    limits: Limits,
    what: &str,
    call: impl Future<Output = Result<T, ConnectorError>>,
) -> Result<T, ConnectorError> {
    match tokio::time::timeout(limits.operation, call).await {
        Ok(result) => result,
        Err(_) => Err(ConnectorError::Transport(format!(
            "{what} did not return within {}s (operation_timeout)",
            limits.operation.as_secs()
        ))),
    }
}

/// Tracks the last published link status per device so the runtime can publish the
/// contract-required transitions: `degraded` when a whole poll batch fails (e.g. the device
/// dropped mid-run), back to `connected` when reads recover. A device whose initial connect
/// failed stays `disconnected` — failing reads add no information there.
struct LinkTracker {
    protocol: String,
    states: HashMap<String, LinkStatus>,
    /// Last device descriptor seen per device, re-attached to transition reports so the
    /// retained link message keeps carrying it.
    infos: HashMap<String, serde_json::Value>,
}

impl LinkTracker {
    fn new(protocol: &str) -> Self {
        LinkTracker {
            protocol: protocol.to_string(),
            states: HashMap::new(),
            infos: HashMap::new(),
        }
    }

    /// Publish connector-produced link reports (from `connect`) and record their status.
    ///
    /// `config` is the *live* configuration: the device `type` echoed on the status is read
    /// from it at publish time rather than cached, because a management command (§6.3)
    /// republishes the link status as part of applying a reload — a cached map would still
    /// hold the pre-reload types there, and the retained status of a device that a
    /// `define-device` just added would carry no type at all.
    async fn publish_reports(
        &mut self,
        client: &Mqtt,
        reports: &[LinkReport],
        config: &ConnectorConfig,
    ) -> Result<(), BoxError> {
        for report in reports {
            log_link_report(self.states.get(&report.device).copied(), report);
            self.states.insert(report.device.clone(), report.status);
            if let Some(info) = &report.info {
                self.infos.insert(report.device.clone(), info.clone());
            }
        }
        publish_links(client, &self.protocol, reports, config).await
    }

    /// Record a device descriptor without publishing, so a later transition publish carries
    /// it (used when a reconnect succeeded but the link waits for reads to confirm).
    fn stash_info(&mut self, device: &str, info: Option<serde_json::Value>) {
        if let Some(info) = info {
            self.infos.insert(device.to_string(), info);
        }
    }

    /// Publish a link report only when it changes the recorded status — reconnect attempts
    /// repeat on a backoff schedule and must not re-publish the same retained status.
    async fn publish_if_changed(
        &mut self,
        client: &Mqtt,
        report: &LinkReport,
        config: &ConnectorConfig,
    ) {
        if self.states.get(&report.device) == Some(&report.status) {
            return;
        }
        if let Err(e) = self
            .publish_reports(client, std::slice::from_ref(report), config)
            .await
        {
            warn!(device = %report.device, "failed to publish link transition: {e}");
        }
    }

    /// Record the outcome of one poll batch for `device` (`healthy` = at least one point was
    /// readable) and publish a retained link transition when the status changed.
    async fn note_poll(
        &mut self,
        client: &Mqtt,
        device: &str,
        healthy: bool,
        reason: Option<String>,
        config: &ConnectorConfig,
    ) {
        let current = self.states.get(device).copied();
        let Some(new) = next_link_state(current, healthy) else {
            return;
        };
        let report = LinkReport {
            device: device.to_string(),
            status: new,
            reason,
            info: self.infos.get(device).cloned(),
        };
        if let Err(e) = self
            .publish_reports(client, std::slice::from_ref(&report), config)
            .await
        {
            warn!(%device, "failed to publish link transition: {e}");
        }
    }

    /// Publish every recorded status again, unchanged, for a broker that lost its retained
    /// messages. Devices a management command removed are skipped, and the failure `reason`
    /// is not recorded, so a republished status carries none.
    async fn republish(
        &self,
        client: &Mqtt,
        config: &ConnectorConfig,
    ) -> Result<(), BoxError> {
        let mut reports: Vec<LinkReport> = self
            .states
            .iter()
            .filter(|(device, _)| config.devices.iter().any(|d| &d.name == *device))
            .map(|(device, status)| LinkReport {
                device: device.clone(),
                status: *status,
                reason: None,
                info: self.infos.get(device).cloned(),
            })
            .collect();
        reports.sort_by(|a, b| a.device.cmp(&b.device));
        publish_links(client, &self.protocol, &reports, config).await
    }
}

/// Remembers which points last read `bad`, and why, so an unreadable point is logged when it
/// starts failing and when it recovers rather than on every poll. The link status covers a whole
/// device failing; this covers one point failing on a device that otherwise reads fine (a wrong
/// register, an unknown node id), whose reason would otherwise exist only in the sample payload.
#[derive(Default)]
struct PointHealth {
    errors: HashMap<(String, String), String>,
}

impl PointHealth {
    fn note(&mut self, device: &str, samples: &[Sample], batch: bool) {
        for (warning, point, line) in self.changes(device, samples, batch) {
            if warning {
                warn!(%device, %point, "{line}");
            } else {
                info!(%device, %point, "{line}");
            }
        }
    }

    /// The lines to log for `device`'s samples: `(warning, point, line)`. A read `batch` with no
    /// good sample is the device failing, which the link status reports: it is neither logged per
    /// point nor recorded, so the points do not "recover" one by one afterwards. A pushed sample
    /// arrives alone and says nothing about the rest of the device, so it is always judged.
    /// Pure apart from the recorded errors, so the rules are unit-testable.
    fn changes(&mut self, device: &str, samples: &[Sample], batch: bool) -> Vec<(bool, String, String)> {
        if batch && !samples.iter().any(|s| s.quality != Quality::Bad) {
            return Vec::new();
        }
        let mut lines = Vec::new();
        for sample in samples {
            let key = (device.to_string(), sample.point.clone());
            if sample.quality == Quality::Bad {
                let error = sample.error.clone().unwrap_or_else(|| "bad quality".to_string());
                if self.errors.get(&key) != Some(&error) {
                    lines.push((true, sample.point.clone(), format!("point unreadable: {error}")));
                    self.errors.insert(key, error);
                }
            } else if self.errors.remove(&key).is_some() {
                lines.push((false, sample.point.clone(), "point readable again".to_string()));
            }
        }
        lines
    }

    /// Forget a device's points: a reload may have changed or removed them.
    fn clear(&mut self) {
        self.errors.clear();
    }
}

/// Largest MQTT packet the connector sends or accepts. rumqttc's default of 10 KiB is smaller
/// than the retained state messages legitimately get: the link status lists every point of its
/// device (§8), which passes 10 KiB at a few hundred points, and the capability descriptor
/// carries the point labels (§7). An oversized publish is not an error where it is made — the
/// event loop drops the connection instead, and the republish on reconnect fails the same way,
/// so the connector would never stay connected. The C runtime (libmosquitto) has no such limit.
const MQTT_MAX_PACKET_SIZE: usize = 1024 * 1024;

/// Reconnect backoff bounds: first retry after one second, doubling to a one-minute cap.
const RECONNECT_INITIAL: Duration = Duration::from_secs(1);
const RECONNECT_MAX: Duration = Duration::from_secs(60);

/// The delay to wait after a reconnect attempt that did not restore data flow. Pure so the
/// schedule is unit-testable.
fn next_backoff(current: Duration) -> Duration {
    current.saturating_mul(2).min(RECONNECT_MAX)
}

/// One device pending transport recovery: entries are created when a whole poll batch fails,
/// re-armed after every reconnect attempt, and removed only once reads succeed again.
///
/// While `pending` the device is not read (contract §8.1): its transport is what failed, so it
/// waits for the reconnect. A reconnect that restores the transport clears it, and the next read
/// decides: a healthy one removes the entry, a failing one sets `pending` again, and the device
/// waits for the next attempt, a doubled backoff later.
struct ReconnectEntry {
    delay: Duration,
    due: Instant,
    pending: bool,
}

impl ReconnectEntry {
    fn new() -> Self {
        ReconnectEntry {
            delay: RECONNECT_INITIAL,
            due: Instant::now() + RECONNECT_INITIAL,
            pending: true,
        }
    }

    fn re_arm(&mut self) {
        self.delay = next_backoff(self.delay);
        self.due = Instant::now() + self.delay;
    }
}

/// Note a read of `device` that failed: it goes on the reconnect schedule, or back to waiting
/// for the attempt its entry already has.
fn read_failed(reconnects: &mut HashMap<String, ReconnectEntry>, device: &str) {
    reconnects
        .entry(device.to_string())
        .or_insert_with(ReconnectEntry::new)
        .pending = true;
}

/// Whether `device` has points delivered by push: a live subscription, which shows its transport
/// works whatever its polled points read.
fn pushing(config: &ConnectorConfig, subscribed: &HashSet<(usize, String)>, device: &str) -> bool {
    config
        .devices
        .iter()
        .position(|d| d.name == device)
        .is_some_and(|index| subscribed.iter().any(|(i, _)| *i == index))
}

/// The devices not to read this tick: those waiting for a reconnect (§8.1).
fn awaiting_reconnect(
    config: &ConnectorConfig,
    reconnects: &HashMap<String, ReconnectEntry>,
) -> HashSet<usize> {
    config
        .devices
        .iter()
        .enumerate()
        .filter(|(_, d)| reconnects.get(&d.name).is_some_and(|e| e.pending))
        .map(|(i, _)| i)
        .collect()
}

/// Try to re-establish one unhealthy device. Prefers the connector's per-device
/// [`Connector::reconnect`]; falls back to a full [`Connector::connect`] when unsupported.
///
/// A successful transport reconnect is deliberately NOT published as `connected`: an
/// application-level outage keeps the transport connectable while reads still fail, and
/// publishing `connected` here would make the retained link status flap. The next healthy
/// poll batch publishes the `connected` transition (with the stashed device descriptor);
/// failed attempts publish `disconnected` once via `publish_if_changed`.
/// Returns true when the transport is back, so the caller can re-arm anything that died with
/// the old one (push subscriptions).
async fn attempt_reconnect(
    connector: &mut Box<dyn Connector>,
    client: &Mqtt,
    links: &mut LinkTracker,
    device: &str,
    limits: Limits,
    config: &ConnectorConfig,
) -> bool {
    debug!(%device, "attempting reconnect");
    let reports: Vec<LinkReport> = match bounded(
        limits,
        "reconnect",
        connector.reconnect(&device.to_string()),
    )
    .await
    {
        Ok(report) => vec![report],
        Err(ConnectorError::Unsupported(_)) => match bounded(limits, "connect", connector.connect()).await {
            Ok(reports) => reports,
            Err(e) => {
                warn!(%device, "reconnect (full connect) failed: {e}");
                return false;
            }
        },
        Err(e) => {
            warn!(%device, "reconnect failed: {e}");
            return false;
        }
    };
    let mut restored = false;
    for report in reports {
        if report.status == LinkStatus::Connected {
            if report.device == device {
                restored = true;
            }
            links.stash_info(&report.device, report.info.clone());
        } else {
            links.publish_if_changed(client, &report, config).await;
        }
    }
    restored
}

/// Log a link report about to be published, as the C runtime does. A device whose connect fails
/// otherwise leaves no trace in the log: the connector returns the failure inside a
/// `disconnected` report rather than as an error, and only the retained link status carried the
/// reason.
fn log_link_report(previous: Option<LinkStatus>, report: &LinkReport) {
    if let Some((warning, line)) = link_log_line(previous, report) {
        if warning {
            warn!(device = %report.device, "{line}");
        } else {
            info!(device = %report.device, "{line}");
        }
    }
}

/// The log line for a link report, and whether it is a warning; `None` when there is nothing new
/// to say. A transition is always logged. A report that is not `connected` is logged even when
/// the status is unchanged: it comes from a connect (startup or reload), and a reload that leaves
/// a device failing is worth a line. Reconnect attempts reach here only on a change
/// (`publish_if_changed`), so a device that stays down is not logged on every retry. Pure so the
/// rules are unit-testable.
fn link_log_line(previous: Option<LinkStatus>, report: &LinkReport) -> Option<(bool, String)> {
    let status = report.status.as_str();
    match report.status {
        LinkStatus::Connected => {
            (previous != Some(LinkStatus::Connected)).then(|| (false, format!("link {status}")))
        }
        LinkStatus::Degraded | LinkStatus::Disconnected => Some((
            true,
            match &report.reason {
                Some(reason) => format!("link {status}: {reason}"),
                None => format!("link {status}"),
            },
        )),
    }
}

/// The link state to publish after a poll batch, or `None` when nothing changed. Pure so the
/// transition rules are unit-testable.
fn next_link_state(current: Option<LinkStatus>, healthy: bool) -> Option<LinkStatus> {
    if healthy {
        (current != Some(LinkStatus::Connected)).then_some(LinkStatus::Connected)
    } else {
        match current {
            // never connected: stay disconnected rather than "upgrade" to degraded
            Some(LinkStatus::Disconnected) | None => None,
            Some(LinkStatus::Degraded) => None,
            Some(LinkStatus::Connected) => Some(LinkStatus::Degraded),
        }
    }
}

/// A single scheduled read job for one point on one device.
struct ScheduleEntry {
    device_index: usize,
    point: PointRef,
    interval: Duration,
    next_due: Instant,
}

/// A point's next poll after the one due at `due`, read at `now`: on its interval's grid, so a
/// tick handled a little late does not push every later poll back by a tick. A point that fell
/// a whole interval behind starts again from `now`.
fn next_due(due: Instant, interval: Duration, now: Instant) -> Instant {
    let next = due + interval;
    if next <= now {
        now + interval
    } else {
        next
    }
}

/// Run the connector under the SDK runtime until the process receives Ctrl-C or SIGTERM.
///
/// `config_path` is the file the typed `config` was loaded from; the runtime keeps the raw
/// document so management commands (§6.3) can patch and persist it.
pub async fn run(
    connector: Box<dyn Connector>,
    config: ConnectorConfig,
    config_path: PathBuf,
) -> Result<(), BoxError> {
    run_until(connector, config, config_path, shutdown_signal()).await
}

/// Resolve when the process is asked to stop: Ctrl-C (all platforms) or SIGTERM (unix, what
/// systemd sends on `systemctl stop`).
pub async fn shutdown_signal() {
    #[cfg(unix)]
    {
        use tokio::signal::unix::{signal, SignalKind};
        let mut term = match signal(SignalKind::terminate()) {
            Ok(s) => s,
            Err(_) => {
                let _ = tokio::signal::ctrl_c().await;
                return;
            }
        };
        tokio::select! {
            _ = tokio::signal::ctrl_c() => {}
            _ = term.recv() => {}
        }
    }
    #[cfg(not(unix))]
    {
        let _ = tokio::signal::ctrl_c().await;
    }
}

/// Run the connector under the SDK runtime until `shutdown` resolves.
///
/// This is the composable variant of [`run`]: a host binary that runs several connectors in
/// one process passes each instance the same shutdown trigger and supervises them itself.
pub async fn run_until(
    connector: Box<dyn Connector>,
    config: ConnectorConfig,
    config_path: PathBuf,
    shutdown: impl std::future::Future<Output = ()> + Send,
) -> Result<(), BoxError> {
    run_until_watched(connector, config, config_path, shutdown, Progress::new()).await
}

/// Same as [`run_until`], but stamping `progress` on every loop iteration so a supervisor can
/// tell a wedged connector from a quiet one and restart it (see [`Progress`]).
pub async fn run_until_watched(
    connector: Box<dyn Connector>,
    config: ConnectorConfig,
    config_path: PathBuf,
    shutdown: impl std::future::Future<Output = ()> + Send,
    progress: Progress,
) -> Result<(), BoxError> {
    let never = Arc::new(tokio::sync::Notify::new());
    run_until_reloadable(connector, config, config_path, shutdown, progress, never)
        .await
        .map(|_| ())
}

/// How long a connector attempt waits for the broker to accept its session before it fails.
const BROKER_CONNECT_TIMEOUT: Duration = Duration::from_secs(10);
/// How long one publish may wait for the MQTT client to take it: long enough for a busy but
/// connected client, short enough that a connection gone before the event loop noticed (a
/// half-open socket) does not hold up the main loop for long.
const PUBLISH_TIMEOUT: Duration = Duration::from_secs(2);
/// How long a stopping connector gives its final health and DISCONNECT to reach the broker.
const MQTT_FLUSH_TIMEOUT: Duration = Duration::from_secs(2);

/// A spawned task that is cancelled when its handle is dropped. A plain `JoinHandle` detaches the
/// task instead, so whoever gives up on it — a cancelled supervisor, a connector attempt that
/// ended — would leave it running.
pub struct AbortOnDrop<T>(pub tokio::task::JoinHandle<T>);

impl<T> Drop for AbortOnDrop<T> {
    fn drop(&mut self) {
        self.0.abort();
    }
}

impl<T> Future for AbortOnDrop<T> {
    type Output = Result<T, tokio::task::JoinError>;

    fn poll(
        mut self: std::pin::Pin<&mut Self>,
        cx: &mut std::task::Context<'_>,
    ) -> std::task::Poll<Self::Output> {
        std::pin::Pin::new(&mut self.0).poll(cx)
    }
}

/// How [`run_until_reloadable`] ended.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum RunExit {
    /// `shutdown` resolved.
    Stopped,
    /// A reload found a change the running connector cannot adopt in place — another service
    /// name, protocol, broker or stall timeout: the caller restarts it from the file.
    Restart,
}

/// Same as [`run_until_watched`], and re-reading `config_path` each time `reload` is notified.
/// The host binary notifies it on SIGHUP, so an edited configuration takes effect without
/// restarting the service.
///
/// A reload is applied in place, the way a management command's change is (§6.3): the protocol
/// module is reconfigured, every device reconnected, and the retained capability descriptor and
/// link status republished, while the MQTT session — and with it the service health — stays up.
/// A file that no longer loads, or that the protocol module rejects, is reported and the running
/// configuration kept; a file that resolves to the configuration already running changes nothing.
pub async fn run_until_reloadable(
    mut connector: Box<dyn Connector>,
    mut config: ConnectorConfig,
    config_path: PathBuf,
    shutdown: impl std::future::Future<Output = ()> + Send,
    progress: Progress,
    reload: Arc<tokio::sync::Notify>,
) -> Result<RunExit, BoxError> {
    let mut limits = Limits::from_config(&config);
    let protocol = config.connector.protocol.clone();
    let service = config.connector.service_name();

    // Keep the raw configuration document so management commands can patch & persist it
    // (preserving comments/formatting via toml_edit).
    let mut config_doc: DocumentMut = std::fs::read_to_string(&config_path)
        .ok()
        .and_then(|t| t.parse::<DocumentMut>().ok())
        .unwrap_or_default();

    // 1. Configure the protocol module with the parsed config.
    configure(connector.as_mut(), &config).map_err(|e| format!("configure failed: {e}"))?;
    let mut caps = connector.capabilities();
    augment_management_caps(&mut caps);
    augment_batch_caps(&mut caps);

    // 2. MQTT setup.
    let health_topic = format!("te/device/main/service/{service}/status/health");
    let cap_topic = format!("te/device/main/service/{service}/ot/capabilities");
    // Device commands for the whole protocol, and management commands for this service (§6).
    // Every instance of the protocol on the broker receives every device command, so the one
    // it acts on is decided per message (`route_command`) against the live configuration —
    // which define-device/remove-device change, so a subscription per device would go stale.
    let device_cmd_sub = format!("te/device/+/ot/{protocol}/cmd/+/+");
    let service_cmd_sub = format!("te/device/main/service/{service}/ot/cmd/+/+");

    let mut opts = MqttOptions::new(
        format!("{service}-{protocol}"),
        config.mqtt.host.clone(),
        config.mqtt.port,
    );
    opts.set_keep_alive(Duration::from_secs(30));
    opts.set_max_packet_size(MQTT_MAX_PACKET_SIZE, MQTT_MAX_PACKET_SIZE);
    let down_payload = serde_json::json!({
        "status": "down",
        "time": format_rfc3339_ms(OffsetDateTime::now_utc())
    })
    .to_string();
    opts.set_last_will(LastWill::new(
        health_topic.clone(),
        down_payload,
        QoS::AtLeastOnce,
        true,
    ));

    let (client, mut eventloop) = AsyncClient::new(opts, 32);

    // Drive the MQTT event loop from its own task, forwarding incoming publishes to the main
    // loop. The event loop MUST NOT share a select loop with publishing: while the broker is
    // unreachable the client's request queue fills, `publish().await` then blocks the shared
    // loop, the event loop stops being polled, and the connector wedges permanently — even
    // after the broker comes back. (Observed when the connector service started before the
    // broker.) A dedicated task keeps draining the queue no matter what the main loop awaits.
    let (incoming_tx, mut incoming_rx) = tokio::sync::mpsc::channel::<rumqttc::Publish>(32);
    // Every CONNACK after the first is a reconnect. The session is clean, so the broker has
    // forgotten the command subscriptions (commands would silently never arrive again), and a
    // broker that restarted without persistence every retained message too. The main loop owns
    // what must be restored — the live config and link states — so this task only signals it.
    let reconnected = Arc::new(tokio::sync::Notify::new());
    let reconnected_tx = reconnected.clone();
    // Whether the broker is connected right now. While it is not, the event loop only retries the
    // connection and never reads the client's request queue, so whatever is published fills it
    // and the next `publish().await` blocks — and the main loop with it: no reload, no stop, until
    // the broker is back. The main loop checks this before publishing samples.
    let (online_tx, mut online) = tokio::sync::watch::channel(false);
    let client = Mqtt {
        client,
        online: online.clone(),
    };
    // Ends with this function, however it returns: the process may host other connectors and
    // restart this one, and a leaked event loop would keep its session connected (or keep
    // reconnecting) behind it.
    let mut mqtt_task = AbortOnDrop(tokio::spawn(async move {
        let mut sessions = 0u64;
        loop {
            match eventloop.poll().await {
                Ok(Event::Incoming(Packet::Publish(p))) => {
                    if incoming_tx.send(p).await.is_err() {
                        break; // runtime shut down
                    }
                }
                Ok(Event::Incoming(Packet::ConnAck(_))) => {
                    online_tx.send_replace(true);
                    sessions += 1;
                    if sessions > 1 {
                        info!("reconnected to MQTT broker");
                        reconnected_tx.notify_one();
                    }
                }
                // The clean shutdown's DISCONNECT is written, after everything queued before it
                // (the final health "down"): this session is over.
                Ok(Event::Outgoing(rumqttc::Outgoing::Disconnect)) => break,
                Ok(_) => {}
                Err(rumqttc::ConnectionError::RequestsDone) => break,
                Err(e) => {
                    online_tx.send_replace(false);
                    warn!("mqtt event loop error: {e}; retrying");
                    tokio::time::sleep(Duration::from_secs(1)).await;
                }
            }
        }
    }));

    // The broker must accept the session before the connector starts: nothing it publishes could
    // be delivered otherwise, and a wrong host or port would pass for a running connector. As in
    // the C runtime, not connecting fails this attempt, which the host retries on its backoff — or
    // at once on a reload, since the fix is usually in the file. A stop or a reload is honoured
    // while waiting.
    tokio::pin!(shutdown);
    let broker = format!("{}:{}", config.mqtt.host, config.mqtt.port);
    tokio::select! {
        _ = &mut shutdown => return Ok(RunExit::Stopped),
        _ = reload.notified() => {
            info!("reload requested while connecting to the MQTT broker {broker}; restarting");
            return Ok(RunExit::Restart);
        }
        connected = tokio::time::timeout(BROKER_CONNECT_TIMEOUT, online.wait_for(|up| *up)) => {
            if !matches!(connected, Ok(Ok(_))) {
                return Err(format!(
                    "cannot connect to the MQTT broker {broker} within {}s",
                    BROKER_CONNECT_TIMEOUT.as_secs()
                )
                .into());
            }
        }
    }

    // 3. Publish capability descriptor + service health (retained).
    let endpoints = Budgets::new(&config, |d| connector.endpoint(&d.to_string())).describe();
    publish_retained(&client, &cap_topic, capability_payload(&caps, &config, Some(endpoints))).await?;
    publish_health(&client, &health_topic, "up").await?;
    client.subscribe(&device_cmd_sub, QoS::AtLeastOnce).await?;
    client.subscribe(&service_cmd_sub, QoS::AtLeastOnce).await?;
    info!(%protocol, %service, "connector started");

    // 4. Connect to devices and publish link status.
    let mut links = LinkTracker::new(&protocol);
    match bounded(limits, "connect", connector.connect()).await {
        Ok(reports) => links.publish_reports(&client, &reports, &config).await?,
        Err(e) => warn!("initial connect failed: {e}"),
    }
    // 5. Set up push delivery for subscribe-capable connectors, then build the polling
    // schedule for everything that is not pushed. The runtime keeps `sample_tx` alive for
    // the whole run so re-subscribing after a config reload reuses the same channel.
    let (sample_tx, mut sample_rx) = tokio::sync::mpsc::channel::<Sample>(256);
    let (mut subscribed, subscribe_failed) =
        setup_subscriptions(&mut connector, &config, caps.subscribe, &sample_tx, limits).await;
    let mut schedule = build_schedule(&config, &subscribed);
    let mut meta_index = build_meta_index(&config);
    let mut reporter = Reporter::new(&config);
    let mut point_health = PointHealth::default();
    let mut publisher = Publisher::new(&protocol, &config, None);
    // Devices whose transport needs re-establishing, keyed by device name.
    let mut reconnects: HashMap<String, ReconnectEntry> = HashMap::new();
    // A device whose subscribe failed may have points it cannot poll, so it needs
    // re-establishing even though its polls (if any) are succeeding.
    for device in subscribe_failed {
        reconnects.entry(device).or_insert_with(ReconnectEntry::new);
    }
    // Devices with polled points whose push delivery died (see `PushAction::Recover`).
    let mut push_recovery: HashMap<String, ReconnectEntry> = HashMap::new();
    // Concurrent reads (§5.6): the budgets of the devices' endpoints, the devices with a read in
    // flight, and where those reads hand back their results.
    let mut budgets = Budgets::new(&config, |d| connector.endpoint(&d.to_string()));
    let mut reading: HashSet<usize> = HashSet::new();
    let (read_tx, mut read_rx) =
        tokio::sync::mpsc::channel::<(usize, Vec<PointRef>, Result<Vec<Sample>, ConnectorError>)>(64);
    // Wait for every read in flight and publish its result: before a command or a reload, which
    // may write to a device or replace its connection, and before stopping.
    macro_rules! drain_reads {
        () => {
            while !reading.is_empty() {
                let Some((device_index, points, result)) = read_rx.recv().await else { break };
                reading.remove(&device_index);
                let device = config.devices[device_index].name.clone();
                on_poll_result(
                    &device, &points, caps.protocol, result, &client, &config, &mut links, &mut publisher, &mut reporter,
                    &subscribed,
                    &mut point_health, &mut reconnects, &meta_index,
                ).await;
            }
        };
    }

    // 6. Main loop: poll due points on a tick, route commands from the MQTT event-loop task.
    let mut tick = tokio::time::interval(Duration::from_millis(200));
    tick.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);
    // Set inside the loop: acted on after the iteration (`rearm`), or once the loop ends (`exit`).
    let mut rearm = false;
    let mut exit = RunExit::Stopped;

    loop {
        tokio::select! {
            _ = &mut shutdown => {
                info!("shutdown requested");
                break;
            }
            Some((device_index, points, result)) = read_rx.recv() => {
                reading.remove(&device_index);
                let device = config.devices[device_index].name.clone();
                on_poll_result(
                    &device, &points, caps.protocol, result, &client, &config, &mut links, &mut publisher, &mut reporter,
                    &subscribed,
                    &mut point_health, &mut reconnects, &meta_index,
                ).await;
                // A read that took longer than its points' interval left them due: read them
                // again now rather than at the next tick, which would stretch the interval to a
                // whole number of ticks.
                let now = Instant::now();
                if schedule.iter().any(|e| e.device_index == device_index && e.next_due <= now) {
                    tick.reset_immediately();
                }
                progress.mark();
            }
            _ = tick.tick() => {
                // Pushed points are off the poll schedule, so no failing read reveals a dead
                // session behind them: ask the connector whether push delivery is still live.
                let pushed = pushed_devices(&subscribed, &schedule);
                for &(device_index, polled) in &pushed {
                    // A device being read is left alone until its read returns (§5.6); it is
                    // asked on a later tick.
                    if reading.contains(&device_index) {
                        continue;
                    }
                    let device = config.devices[device_index].name.clone();
                    let result =
                        bounded(limits, "check_subscription", connector.check_subscription(&device))
                            .await;
                    let reason = result.as_ref().err().map(|e| e.to_string());
                    match push_action(&result, polled) {
                        PushAction::Link { healthy: true } => {
                            links.note_poll(&client, &device, true, None, &config).await;
                            publisher.set_stale(&device, false);
                            reconnects.remove(&device);
                        }
                        PushAction::Link { healthy: false } => {
                            if !reconnects.contains_key(&device) {
                                warn!(%device, "push delivery is down: {}", reason.as_deref().unwrap_or_default());
                            }
                            links.note_poll(&client, &device, false, reason, &config).await;
                            publisher.set_stale(&device, true);
                            read_failed(&mut reconnects, &device);
                        }
                        PushAction::Recover { dead: true } => {
                            if !push_recovery.contains_key(&device) {
                                warn!(%device, "push delivery is down: {}", reason.as_deref().unwrap_or_default());
                            }
                            push_recovery.entry(device).or_insert_with(ReconnectEntry::new);
                        }
                        PushAction::Recover { dead: false } => {
                            push_recovery.remove(&device);
                        }
                        PushAction::Unknown => {}
                    }
                }
                retain_pushed(&mut push_recovery, &config, &pushed);
                // The reporting policy (§5.3): held and settled readings whose time has come, and
                // the heartbeat reads of pushed points that have been quiet too long.
                // Neither a device with a read in flight (§5.6) nor one waiting for its
                // reconnect (§8.1) is read for a heartbeat.
                let paused = awaiting_reconnect(&config, &reconnects);
                let busy: HashSet<usize> = reading.union(&paused).copied().collect();
                let (held, reads) = reporter.due(&subscribed, &busy);
                for mut s in held {
                    publisher.reading(&client, &mut s, &meta_index).await;
                }
                publisher.end_of_pass(&client).await;
                for (device_index, points) in reads {
                    let device = config.devices[device_index].name.clone();
                    let result = stamped(bounded(limits, "read", connector.read_points(&device, &points)).await);
                    let failure = match &result {
                        Err(ConnectorError::Unsupported(_)) | Ok(_) => None,
                        Err(e) => Some(e.to_string()),
                    };
                    let samples = reporter.heartbeat_result(caps.protocol, &device, &points, result);
                    let healthy = samples.iter().any(|s| s.quality != crate::model::Quality::Bad);
                    if failure.is_none() {
                        point_health.note(&device, &samples, true);
                    }
                    for s in samples {
                        for mut s in reporter.offer(map_sample(s, &meta_index), &subscribed) {
                            publisher.reading(&client, &mut s, &meta_index).await;
                        }
                    }
                    publisher.end_of_pass(&client).await;
                    // A heartbeat read is evidence about the device like a poll is.
                    if let Some(reason) = failure {
                        warn!(%device, "heartbeat read failed: {reason}");
                        links.note_poll(&client, &device, false, Some(reason), &config).await;
                        publisher.set_stale(&device, true);
                        read_failed(&mut reconnects, &device);
                    } else if healthy {
                        links.note_poll(&client, &device, true, None, &config).await;
                        publisher.set_stale(&device, false);
                    }
                }
                // The poll comes after the subscription check and the heartbeat reads above:
                // they skip a device with a read in flight (§5.6), and a read started here
                // would make every device it polls look busy to them on every tick, so a
                // pushed point beside polled ones would never get its heartbeat. Here a busy
                // device is one whose read from an earlier tick has not returned yet.
                let now = Instant::now();
                // Gather due points grouped by device. A device still being read keeps its
                // points due, so they are read as soon as its read returns.
                let mut due: HashMap<usize, Vec<PointRef>> = HashMap::new();
                // A device waiting for its reconnect is not polled (§8.1): its points stay due,
                // and are read once the transport is back.
                let paused = awaiting_reconnect(&config, &reconnects);
                for entry in schedule.iter_mut() {
                    if entry.next_due <= now
                        && !reading.contains(&entry.device_index)
                        && !paused.contains(&entry.device_index)
                    {
                        due.entry(entry.device_index).or_default().push(entry.point.clone());
                        entry.next_due = next_due(entry.next_due, entry.interval, now);
                    }
                }
                for (device_index, points) in due {
                    // One read per device: a device still being read skips this round.
                    if reading.contains(&device_index) {
                        continue;
                    }
                    let device = config.devices[device_index].name.clone();
                    // A module that hands out a reader is read from a task of its own, within the
                    // endpoint's budget (§5.6); the result comes back on `read_rx`.
                    if let Some(reader) = connector.reader(&device) {
                        // A device due to be reconnected is not read first: the reconnect below
                        // needs it idle, and its transport is what failed.
                        if reconnects.get(&device).is_some_and(|e| e.due <= now) {
                            continue;
                        }
                        reading.insert(device_index);
                        let budgets = budgets.clone();
                        let done = read_tx.clone();
                        tokio::spawn(async move {
                            let inflight = budgets.acquire(device_index, reader.wanted(&points)).await;
                            let result = stamped(bounded(limits, "read", reader.read_points(&points, &inflight)).await);
                            drop(inflight);
                            let _ = done.send((device_index, points, result)).await;
                        });
                        continue;
                    }
                    let result = stamped(bounded(limits, "read", connector.read_points(&device, &points)).await);
                    on_poll_result(
                        &device, &points, caps.protocol, result, &client, &config, &mut links, &mut publisher, &mut reporter,
                    &subscribed,
                        &mut point_health, &mut reconnects, &meta_index,
                    ).await;
                }
                // The loop completed an iteration: samples published, reconnects attempted.
                // A supervisor watching this marker restarts the connector if it stops moving.
                progress.mark();
                // Re-establish unhealthy devices on their backoff schedule. Entries stay
                // until reads succeed: a transport that reconnects while the device still
                // fails (application-level outage) keeps backing off instead of storming.
                let now = Instant::now();
                // A device can be due in both maps; it is reconnected once.
                // A reconnected device waits for its next read (it is no longer `pending`): only
                // a read that fails again makes it due for another attempt.
                let due: BTreeSet<String> = reconnects
                    .iter()
                    .filter(|(_, entry)| entry.pending)
                    .chain(push_recovery.iter())
                    .filter(|(_, entry)| entry.due <= now)
                    // A device being read is reconnected once its read has returned.
                    .filter(|(device, _)| !reading.iter().any(|&i| config.devices[i].name == **device))
                    .map(|(device, _)| device.clone())
                    .collect();
                for device in due {
                    let restored =
                        attempt_reconnect(
                            &mut connector, &client, &mut links, &device, limits, &config,
                        )
                            .await;
                    for pending in [&mut reconnects, &mut push_recovery] {
                        if let Some(entry) = pending.get_mut(&device) {
                            entry.re_arm();
                        }
                    }
                    // The transport is back: the device is read again, and that read decides.
                    if restored {
                        if let Some(entry) = reconnects.get_mut(&device) {
                            entry.pending = false;
                        }
                    }
                    // A push subscription dies with the transport it was created on. Without
                    // re-arming it here the device's subscribed points stay OFF the polling
                    // schedule with nothing delivering them -- silent for good, behind a link
                    // that recovers to `connected` on the next healthy poll.
                    if restored {
                        reporter.reset_device(&device);
                    }
                    if restored && caps.subscribe {
                        if let Some((device_index, device_config)) = config
                            .devices
                            .iter()
                            .enumerate()
                            .find(|(_, d)| d.name == device)
                        {
                            // A re-subscribe that fails leaves points the module may deliver by
                            // push alone with nothing behind them, so the device stays on the
                            // reconnect schedule instead of being treated as recovered.
                            if subscribe_device(
                                &mut connector,
                                &config,
                                device_index,
                                device_config,
                                &sample_tx,
                                limits,
                                &mut subscribed,
                            )
                            .await
                            .is_err()
                            {
                                reconnects
                                    .entry(device.clone())
                                    .or_insert_with(ReconnectEntry::new);
                            }
                            schedule =
                                rebuild_schedule(&schedule, &config, &subscribed, device_index);
                            reporter.invalidate();
                        }
                    }
                }
            }
            Some(first) = sample_rx.recv() => {
                // What is already queued is one delivery: it shares a pass, so pushed readings
                // with one time share a measurement.
                let delivered = OffsetDateTime::now_utc();
                let mut next = Some(first);
                let mut taken = 0;
                while let Some(mut sample) = next.take() {
                    stamp(std::slice::from_mut(&mut sample), delivered);
                    point_health.note(&sample.device.clone(), std::slice::from_ref(&sample), false);
                    for mut sample in reporter.offer(map_sample(sample, &meta_index), &subscribed) {
                        publisher.reading(&client, &mut sample, &meta_index).await;
                    }
                    taken += 1;
                    if taken < SINK_PASS {
                        next = sample_rx.try_recv().ok();
                    }
                }
                publisher.end_of_pass(&client).await;
                progress.mark();
            }
            _ = sleep_until(publisher.next_deadline()) => {
                publisher.due(&client).await;
                progress.mark();
            }
            _ = reconnected.notified() => {
                // A reading published while the broker was away is lost, so the next reading of
                // every point is published whatever its policy.
                reporter.reset_all();
                if let Err(e) = restore_mqtt_session(
                    &client, &[&device_cmd_sub, &service_cmd_sub], &health_topic, &cap_topic,
                    &caps, &config, &links, budgets.describe(),
                ).await {
                    warn!("failed to restore the MQTT session after reconnecting: {e}");
                }
                progress.mark();
            }
            _ = reload.notified() => {
                drain_reads!();
                match reload_from_file(
                    &mut connector, &client, &mut links, &mut config, &mut config_doc,
                    &config_path, &cap_topic, limits,
                ).await {
                    Reloaded::Applied => rearm = true,
                    Reloaded::Unchanged | Reloaded::Kept => {}
                    Reloaded::Restart => {
                        exit = RunExit::Restart;
                        break;
                    }
                }
                progress.mark();
            }
            Some(p) = incoming_rx.recv() => {
                // A write the device rejects or clamps leaves the value it reads back unchanged,
                // which a change filter would withhold — while the parameter twin already shows
                // the written value. So after a write, the device's next readings are published.
                // Every device verb may change the device's values (`write`, `write-batch`, a
                // module's alias such as Modbus `write-coil`, `call-method`); only a new request
                // counts, not the transitions this connector publishes on the same topic.
                let is_request = serde_json::from_slice::<serde_json::Value>(&p.payload)
                    .is_ok_and(|j| j["status"] == "init");
                // A device is never read and written at once, and a management command may
                // replace the configuration under the reads.
                if is_request {
                    drain_reads!();
                }
                // A verb the module does not support is refused without touching the device
                // (§6.1), so it leaves the reporting state alone.
                let written = match route_command(&p.topic, &protocol, &service, &config) {
                    CommandRoute::Device { device, verb }
                        if is_request && is_device_verb(&connector.capabilities(), verb) =>
                    {
                        Some(device.to_string())
                    }
                    _ => None,
                };
                match handle_command(
                    &mut connector, &client, &protocol, &service, &mut links,
                    &mut config, &mut config_doc, &config_path, &cap_topic,
                    &p.topic, &p.payload, limits,
                ).await {
                    // A management command changed the config (see below).
                    Ok(true) => rearm = true,
                    Ok(false) => {}
                    Err(e) => warn!("command handling error: {e}"),
                }
                if let Some(device) = written {
                    reporter.reset_device(&device);
                }
                progress.mark();
            }
        }
        // A new configuration was applied — by a management command or a reload: re-establish
        // push delivery (reconnecting dropped the old subscriptions), and rebuild the polling
        // schedule and everything else derived from the configuration.
        if std::mem::take(&mut rearm) {
            limits = Limits::from_config(&config);
            let failed;
            (subscribed, failed) = setup_subscriptions(
                &mut connector, &config, caps.subscribe, &sample_tx, limits,
            ).await;
            schedule = build_schedule(&config, &subscribed);
            meta_index = build_meta_index(&config);
            reporter = Reporter::new(&config);
            point_health.clear();
            publisher.flush_all(&client).await;
            publisher = Publisher::new(&protocol, &config, Some(publisher));
            // applying the configuration already reconnected every device
            reconnects.clear();
            push_recovery.clear();
            budgets = Budgets::new(&config, |d| connector.endpoint(&d.to_string()));
            // ...except one whose subscribe just failed: its pushed points have nothing
            // delivering them, and polling may not be able to cover them.
            for device in failed {
                reconnects.entry(device).or_insert_with(ReconnectEntry::new);
            }
        }
    }

    drain_reads!();
    publisher.flush_all(&client).await;
    // 7. Clean shutdown: the final health "down", then a DISCONNECT, given a moment to reach the
    // broker (the event loop ends once the DISCONNECT is written). With the broker unreachable
    // there is nothing to send them over, and the broker publishes the last will instead.
    let _ = bounded(limits, "disconnect", connector.disconnect()).await;
    if client.is_online() {
        let flush = async {
            publish_health(&client, &health_topic, "down").await.ok();
            client.disconnect().await.ok();
            let _ = (&mut mqtt_task).await;
        };
        let _ = tokio::time::timeout(MQTT_FLUSH_TIMEOUT, flush).await;
    }
    Ok(exit)
}

/// Publish what a poll read returned and judge the device's link by it: the samples through the
/// report policy and the publisher, then the link status, staleness and reconnect schedule.
#[allow(clippy::too_many_arguments)]
async fn on_poll_result(
    device: &str,
    points: &[PointRef],
    protocol: &'static str,
    result: Result<Vec<Sample>, ConnectorError>,
    client: &Mqtt,
    config: &ConnectorConfig,
    links: &mut LinkTracker,
    publisher: &mut Publisher,
    reporter: &mut Reporter,
    subscribed: &HashSet<(usize, String)>,
    point_health: &mut PointHealth,
    reconnects: &mut HashMap<String, ReconnectEntry>,
    meta_index: &MetaIndex,
) {
    let device = device.to_string();
    let (mut samples, failure, read) = split_link_lost(result, protocol, &device, points);
    for s in samples.iter_mut() {
        // The runtime owns the device identity for polled reads:
        // connectors routinely leave `device` empty, and the sample
        // topic + meta lookup are keyed by the configured name.
        s.device = device.clone();
    }
    let polled = !samples.is_empty();
    // The points of a read that failed outright are not unreadable: the device is.
    if polled && read {
        point_health.note(&device, &samples, true);
    }
    // A batch where every point failed means the device itself is
    // unreachable (a single bad point keeps the link healthy). Judged before
    // the samples are handed on, so they need not be copied.
    let healthy = samples.iter().any(|s| s.quality != crate::model::Quality::Bad);
    let reason = (!healthy)
        .then(|| samples.iter().find_map(|s| s.error.clone()))
        .flatten();
    for s in samples {
        for mut s in reporter.offer(map_sample(s, meta_index), subscribed) {
            publisher.reading(client, &mut s, meta_index).await;
        }
    }
    publisher.end_of_pass(client).await;
    match failure {
        Ok(()) => {
            if polled {
                links.note_poll(client, &device, healthy, reason, config).await;
                publisher.set_stale(&device, !healthy);
                // A whole batch of bad samples speaks against the transport (some modules
                // report a dead one that way), unless push delivery is live on the device: that
                // proves the transport works, and a reconnect would only tear it down (§8). Then
                // the device is `degraded` (note_poll) and nothing more.
                if healthy {
                    reconnects.remove(&device);
                } else if !pushing(config, subscribed, &device) {
                    read_failed(reconnects, &device);
                }
            }
        }
        Err(e) => {
            warn!(%device, "read_points failed: {e}");
            links
                .note_poll(client, &device, false, Some(e.to_string()), config)
                .await;
            publisher.set_stale(&device, true);
            read_failed(reconnects, &device);
        }
    }
}

/// Run the connector without a broker until `shutdown` resolves: every sample is printed to
/// stdout as one JSON envelope per line (NDJSON) instead of being published over MQTT. The
/// envelope carries the source `device`, so interleaved output from several connectors (or
/// devices) stays identifiable.
///
/// This powers `tedge-dot run --output stdout` for local exploration and piping into other
/// tools. It reuses the exact scheduling, subscription, seq and meta handling of the MQTT
/// runtime; link transitions are logged via tracing, and the broker-borne features (health,
/// capabilities, commands/management) are simply absent.
pub async fn run_stdout_until(
    mut connector: Box<dyn Connector>,
    config: ConnectorConfig,
    shutdown: impl std::future::Future<Output = ()> + Send,
) -> Result<(), BoxError> {
    let limits = Limits::from_config(&config);
    configure(connector.as_mut(), &config).map_err(|e| format!("configure failed: {e}"))?;
    let caps = connector.capabilities();

    match bounded(limits, "connect", connector.connect()).await {
        Ok(reports) => {
            for report in &reports {
                info!(device = %report.device, status = report.status.as_str(),
                    reason = report.reason.as_deref().unwrap_or(""), "link");
            }
        }
        Err(e) => warn!("initial connect failed: {e}"),
    }

    let (sample_tx, mut sample_rx) = tokio::sync::mpsc::channel::<Sample>(256);
    let (mut subscribed, subscribe_failed) =
        setup_subscriptions(&mut connector, &config, caps.subscribe, &sample_tx, limits).await;
    let mut schedule = build_schedule(&config, &subscribed);
    let meta_index = build_meta_index(&config);
    let mut reporter = Reporter::new(&config);
    let mut seq_counters: HashMap<(String, String), u64> = HashMap::new();
    let mut reconnects: HashMap<String, ReconnectEntry> = HashMap::new();
    // As in the MQTT runtime: a device whose subscribe failed may have points it cannot poll,
    // so it needs re-establishing even while its polls (if any) succeed.
    for device in subscribe_failed {
        reconnects.entry(device).or_insert_with(ReconnectEntry::new);
    }
    let mut push_recovery: HashMap<String, ReconnectEntry> = HashMap::new();

    let mut tick = tokio::time::interval(Duration::from_millis(200));
    tick.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);
    tokio::pin!(shutdown);

    loop {
        tokio::select! {
            _ = &mut shutdown => break,
            _ = tick.tick() => {
                let now = Instant::now();
                let mut due: HashMap<usize, Vec<PointRef>> = HashMap::new();
                // As in the MQTT runtime: not polled while waiting for a reconnect (§8.1).
                let paused = awaiting_reconnect(&config, &reconnects);
                for entry in schedule.iter_mut() {
                    if entry.next_due <= now && !paused.contains(&entry.device_index) {
                        due.entry(entry.device_index).or_default().push(entry.point.clone());
                        entry.next_due = next_due(entry.next_due, entry.interval, now);
                    }
                }
                for (device_index, points) in due {
                    let device = config.devices[device_index].name.clone();
                    let (mut samples, failure, _) = split_link_lost(
                        stamped(bounded(limits, "read", connector.read_points(&device, &points)).await),
                        caps.protocol,
                        &device,
                        &points,
                    );
                    for s in samples.iter_mut() {
                        s.device = device.clone();
                        for mut s in reporter.offer(map_sample(s.clone(), &meta_index), &subscribed) {
                            print_sample(&mut s, &mut seq_counters, &meta_index);
                        }
                    }
                    match failure {
                        Ok(()) => {
                            // An empty batch says nothing about the device: every due point may
                            // simply be delivered by push. Treating it as healthy cleared the
                            // reconnect entry and stranded a device whose subscription had
                            // failed, with nothing left to retry it -- the MQTT runtime guards
                            // the same way, and the two must not disagree on the same config.
                            if !samples.is_empty() {
                                let healthy =
                                    samples.iter().any(|s| s.quality != crate::model::Quality::Bad);
                                // As in the MQTT runtime: no reconnect while push is live.
                                if healthy {
                                    reconnects.remove(&device);
                                } else if !pushing(&config, &subscribed, &device) {
                                    read_failed(&mut reconnects, &device);
                                }
                            }
                        }
                        Err(e) => {
                            warn!(%device, "read_points failed: {e}");
                            read_failed(&mut reconnects, &device);
                        }
                    }
                }
                let pushed = pushed_devices(&subscribed, &schedule);
                for &(device_index, polled) in &pushed {
                    let device = config.devices[device_index].name.clone();
                    let result =
                        bounded(limits, "check_subscription", connector.check_subscription(&device))
                            .await;
                    // No link status here, so both kinds of verdict only drive recovery.
                    let pending = if polled { &mut push_recovery } else { &mut reconnects };
                    match push_action(&result, polled) {
                        PushAction::Link { healthy: true } | PushAction::Recover { dead: false } => {
                            pending.remove(&device);
                        }
                        PushAction::Link { healthy: false } | PushAction::Recover { dead: true } => {
                            if !pending.contains_key(&device) {
                                warn!(%device, "push delivery is down: {}", result.err().map(|e| e.to_string()).unwrap_or_default());
                            }
                            pending.entry(device).or_insert_with(ReconnectEntry::new).pending = true;
                        }
                        PushAction::Unknown => {}
                    }
                }
                retain_pushed(&mut push_recovery, &config, &pushed);
                // Every read here is made in this loop, so no device has one in flight; one
                // waiting for its reconnect is not read (§8.1).
                let paused = awaiting_reconnect(&config, &reconnects);
                let (held, reads) = reporter.due(&subscribed, &paused);
                for mut s in held {
                    print_sample(&mut s, &mut seq_counters, &meta_index);
                }
                for (device_index, points) in reads {
                    let device = config.devices[device_index].name.clone();
                    let result = stamped(bounded(limits, "read", connector.read_points(&device, &points)).await);
                    if let Err(e) = &result {
                        if !matches!(e, ConnectorError::Unsupported(_)) {
                            warn!(%device, "heartbeat read failed: {e}");
                            read_failed(&mut reconnects, &device);
                        }
                    }
                    for s in reporter.heartbeat_result(caps.protocol, &device, &points, result) {
                        for mut s in reporter.offer(map_sample(s, &meta_index), &subscribed) {
                            print_sample(&mut s, &mut seq_counters, &meta_index);
                        }
                    }
                }
                let now = Instant::now();
                let due: BTreeSet<String> = reconnects
                    .iter()
                    .filter(|(_, entry)| entry.pending)
                    .chain(push_recovery.iter())
                    .filter(|(_, entry)| entry.due <= now)
                    .map(|(device, _)| device.clone())
                    .collect();
                for device in due {
                    debug!(%device, "attempting reconnect");
                    let restored = match bounded(limits, "reconnect", connector.reconnect(&device)).await {
                        Ok(report) => report.status == LinkStatus::Connected,
                        Err(ConnectorError::Unsupported(_)) => {
                            match bounded(limits, "connect", connector.connect()).await {
                                Ok(reports) => reports.iter().any(|r| {
                                    r.device == device && r.status == LinkStatus::Connected
                                }),
                                Err(e) => {
                                    warn!(%device, "reconnect (full connect) failed: {e}");
                                    false
                                }
                            }
                        }
                        Err(e) => {
                            warn!(%device, "reconnect failed: {e}");
                            false
                        }
                    };
                    for pending in [&mut reconnects, &mut push_recovery] {
                        if let Some(entry) = pending.get_mut(&device) {
                            entry.re_arm();
                        }
                    }
                    if restored {
                        reporter.reset_device(&device);
                        if let Some(entry) = reconnects.get_mut(&device) {
                            entry.pending = false;
                        }
                    }
                    // As in the MQTT runtime: the subscription died with the old transport.
                    if restored && caps.subscribe {
                        if let Some((device_index, device_config)) = config
                            .devices
                            .iter()
                            .enumerate()
                            .find(|(_, d)| d.name == device)
                        {
                            if subscribe_device(
                                &mut connector,
                                &config,
                                device_index,
                                device_config,
                                &sample_tx,
                                limits,
                                &mut subscribed,
                            )
                            .await
                            .is_err()
                            {
                                reconnects
                                    .entry(device.clone())
                                    .or_insert_with(ReconnectEntry::new);
                            }
                            schedule =
                                rebuild_schedule(&schedule, &config, &subscribed, device_index);
                            reporter.invalidate();
                        }
                    }
                }
            }
            Some(sample) = sample_rx.recv() => {
                let mut sample = sample;
                stamp(std::slice::from_mut(&mut sample), OffsetDateTime::now_utc());
                for mut sample in reporter.offer(map_sample(sample, &meta_index), &subscribed) {
                    print_sample(&mut sample, &mut seq_counters, &meta_index);
                }
            }
        }
    }

    let _ = bounded(limits, "disconnect", connector.disconnect()).await;
    Ok(())
}

/// The reporting policy (§5.3) of every point, in front of the sample topic: which readings are
/// published, which are held for later, and which pushed points need a heartbeat read.
struct Reporter {
    epoch: Instant,
    /// Only points with a policy; every other point publishes every reading.
    states: HashMap<(String, String), ReportState<Sample>>,
    /// How to read each of those points on demand, keyed like `states`.
    points: HashMap<(String, String), (usize, PointRef)>,
    /// Points already warned about a replayed sample without a source time.
    unstamped_replays: HashSet<(String, String)>,
    /// Nothing is due before this time (since `epoch`), so a pass can be skipped until then; a
    /// lower bound, `Duration::ZERO` meaning "look now". See [`ReportState::next_due`].
    next: Duration,
}

impl Reporter {
    fn new(config: &ConnectorConfig) -> Self {
        let epoch = Instant::now();
        let mut states = HashMap::new();
        let mut points = HashMap::new();
        for (device_index, device) in config.devices.iter().enumerate() {
            for point in &device.points {
                let (policy, warning) = crate::report::effective(&config.report_table(device, point));
                if let Some(warning) = warning {
                    warn!(device = %device.name, point = %point.id, "{warning}");
                }
                if policy.is_passthrough() {
                    continue;
                }
                let every_event = point
                    .meta
                    .as_ref()
                    .and_then(|m| m.pointer("/event/every"))
                    .and_then(serde_json::Value::as_bool)
                    .unwrap_or(false);
                if every_event && (policy.on_change || policy.deadband.is_some() || policy.debounce.is_some()) {
                    warn!(
                        "point '{}' of device '{}' raises an event for every reading (meta.event.every) but its report filters changes; readings it withholds raise no event",
                        point.id, device.name
                    );
                }
                let key = (device.name.clone(), point.id.clone());
                states.insert(key.clone(), ReportState::new(policy, Duration::ZERO));
                points.insert(key, (device_index, point_ref(point, device.default_mode)));
            }
        }
        Reporter { epoch, states, points, unstamped_replays: HashSet::new(), next: Duration::ZERO }
    }

    fn now(&self) -> Duration {
        self.epoch.elapsed()
    }

    /// The samples to publish now for this reading: none, the reading, or, for a replayed one, a
    /// held reading whose interval ended in source time first (§5.3).
    /// `subscribed` tells whether the point is pushed, and so whether its heartbeat is read on
    /// demand (see [`due`](Self::due)).
    fn offer(&mut self, sample: Sample, subscribed: &HashSet<(usize, String)>) -> Vec<Sample> {
        let now = self.now();
        self.offer_at(sample, now, subscribed)
    }

    fn offer_at(&mut self, sample: Sample, now: Duration, subscribed: &HashSet<(usize, String)>) -> Vec<Sample> {
        let key = (sample.device.clone(), sample.point.clone());
        let Some(state) = self.states.get_mut(&key) else {
            return vec![sample];
        };
        let pushed = self
            .points
            .get(&key)
            .is_some_and(|(device_index, _)| subscribed.contains(&(*device_index, key.1.clone())));
        let obs = Obs::of(&sample);
        let quality = sample.quality;
        let mut replayed_at = None;
        if sample.replayed {
            match sample.source_ts {
                Some(src) => {
                    replayed_at = Some(Duration::from_millis(
                        u64::try_from(src.unix_timestamp_nanos() / 1_000_000).unwrap_or(0),
                    ));
                }
                None => {
                    if self.unstamped_replays.insert(key) {
                        warn!(
                            device = %sample.device, point = %sample.point,
                            "a replayed sample has no source time; it is reported as a live one"
                        );
                    }
                }
            }
        }
        let out = match replayed_at {
            Some(src) => state.offer_replayed(sample, obs, quality, src, now),
            None => state.offer(sample, obs, quality, now).into_iter().collect(),
        };
        // The offer may have held the reading, armed a debounce or started a replay. A polled
        // point's heartbeat is its next poll, so only a pushed one's pulls the bound in.
        if let Some(at) = state.next_due(pushed) {
            self.next = self.next.min(at);
        }
        out
    }

    /// The subscriptions changed: which points are pushed decides which heartbeats are read.
    fn invalidate(&mut self) {
        self.next = Duration::ZERO;
    }

    /// Held readings to publish now, and the heartbeat reads due, per device index. A device in
    /// `busy` has a read in flight, and a device never has two (§5.6): its heartbeat reads stay
    /// due until that read has returned.
    fn due(
        &mut self,
        subscribed: &HashSet<(usize, String)>,
        busy: &HashSet<usize>,
    ) -> (Vec<Sample>, HashMap<usize, Vec<PointRef>>) {
        let now = self.now();
        self.due_at(now, subscribed, busy)
    }

    fn due_at(
        &mut self,
        now: Duration,
        subscribed: &HashSet<(usize, String)>,
        busy: &HashSet<usize>,
    ) -> (Vec<Sample>, HashMap<usize, Vec<PointRef>>) {
        let mut publish = Vec::new();
        let mut reads: HashMap<usize, Vec<PointRef>> = HashMap::new();
        // Nothing of any point is due yet: a pass would visit every point to find that out.
        if now < self.next {
            return (publish, reads);
        }
        let mut next = Duration::MAX;
        for (key, state) in self.states.iter_mut() {
            let (device_index, point) = &self.points[key];
            let pushed = subscribed.contains(&(*device_index, point.id.clone()));
            // A busy device's point is asked as a polled one: it releases what it holds but asks
            // for no read, so its heartbeat stays due. `next_due` below, asked as pushed, keeps
            // the bound at or before now, and the next pass asks again.
            let due = state.due(now, pushed && !busy.contains(device_index));
            publish.extend(due.publish);
            if due.read {
                reads.entry(*device_index).or_default().push(point.clone());
            }
            if let Some(at) = state.next_due(pushed) {
                next = next.min(at);
            }
        }
        self.next = next;
        (publish, reads)
    }

    /// The outcome of the heartbeat read of `points` on `device`: the samples to offer. A point
    /// the module had nothing for cannot be read on demand, so it gets no more heartbeats; a
    /// failed read is reported as a bad sample for each point, as a failed poll would be. A read
    /// that lost the link part-way keeps the points it read (§5.1, [`ConnectorError::LinkLost`])
    /// and reports the rest as bad.
    fn heartbeat_result(
        &mut self,
        protocol: &'static str,
        device: &str,
        points: &[PointRef],
        result: Result<Vec<Sample>, ConnectorError>,
    ) -> Vec<Sample> {
        match result {
            Ok(mut samples) => {
                for s in samples.iter_mut() {
                    s.device = device.to_string();
                }
                for point in points {
                    if !samples.iter().any(|s| s.point == point.id) {
                        self.no_data(device, &point.id);
                    }
                }
                samples
            }
            Err(ConnectorError::Unsupported(_)) => {
                for point in points {
                    self.no_data(device, &point.id);
                }
                Vec::new()
            }
            Err(ConnectorError::LinkLost { mut samples, reason }) => {
                for s in samples.iter_mut() {
                    s.device = device.to_string();
                }
                let error = ConnectorError::Transport(reason).to_string();
                let unread: Vec<Sample> = points
                    .iter()
                    .filter(|point| !samples.iter().any(|s| s.point == point.id))
                    .map(|point| failed_sample(protocol, device, point, &error))
                    .collect();
                samples.extend(unread);
                samples
            }
            Err(e) => {
                let error = e.to_string();
                points.iter().map(|point| failed_sample(protocol, device, point, &error)).collect()
            }
        }
    }

    fn no_data(&mut self, device: &str, point: &str) {
        if let Some(state) = self.states.get_mut(&(device.to_string(), point.to_string())) {
            debug!(%device, %point, "the point cannot be read on demand; it gets no heartbeat");
            state.no_data();
        }
    }

    /// The device reconnected: publish each of its points' next reading.
    fn reset_device(&mut self, device: &str) {
        let now = self.now();
        self.reset_device_at(device, now);
    }

    fn reset_device_at(&mut self, device: &str, now: Duration) {
        for ((d, _), state) in self.states.iter_mut() {
            if d == device {
                state.reset(now);
            }
        }
        self.next = Duration::ZERO; // every state of the device starts over: look at once
    }

    /// The broker session was restored: a reading published while it was away may be lost.
    fn reset_all(&mut self) {
        let now = self.now();
        self.reset_all_at(now);
    }

    fn reset_all_at(&mut self, now: Duration) {
        for state in self.states.values_mut() {
            state.reset(now);
        }
        self.next = Duration::ZERO;
    }
}

/// Stamp the per-point sequence number and print one sample envelope to stdout (one JSON
/// object per line); the stdout counterpart of [`publish_sample`].
fn print_sample(
    sample: &mut Sample,
    seq_counters: &mut HashMap<(String, String), u64>,
    meta_index: &MetaIndex,
) {
    let counter = seq_counters
        .entry((sample.device.clone(), sample.point.clone()))
        .or_insert(0);
    *counter += 1;
    sample.seq = Some(*counter);
    println!("{}", envelope_with_meta(sample, meta_index));
}

/// Give each sample its time (contract §5): its source time when the module set one, else
/// `read_ts`, the completion time of the read call or the push delivery. One read time per call
/// lets a polled pass share a timestamp, so it batches into one measurement.
fn stamp(samples: &mut [Sample], read_ts: OffsetDateTime) {
    for s in samples {
        s.ts = s.source_ts.unwrap_or(read_ts);
    }
}

/// A `read_points` result with its samples stamped with the call's completion time (`stamp`).
fn stamped(mut result: Result<Vec<Sample>, ConnectorError>) -> Result<Vec<Sample>, ConnectorError> {
    let read_ts = OffsetDateTime::now_utc();
    if let Ok(samples) | Err(ConnectorError::LinkLost { samples, .. }) = &mut result {
        stamp(samples, read_ts);
    }
    result
}

/// A poll's `read_points` result as the samples to publish and the failure to handle. A
/// [`ConnectorError::LinkLost`] has both: the points read before the link was lost are published
/// like any others, and the call then fails like a transport error, so the link goes down now
/// rather than being judged healthy on those points.
///
/// A read that failed outright publishes each requested point bad (§5.1), as a heartbeat read
/// does (`Reporter::heartbeat_result`) and the C runtime does; those samples are not the
/// module's readings, so the third value, whether the module read anything, is false. After a
/// [`ConnectorError::LinkLost`] the points not read were not looked at and publish nothing, as
/// in C.
fn split_link_lost(
    result: Result<Vec<Sample>, ConnectorError>,
    protocol: &'static str,
    device: &str,
    points: &[PointRef],
) -> (Vec<Sample>, Result<(), ConnectorError>, bool) {
    match result {
        Ok(samples) => (samples, Ok(()), true),
        Err(ConnectorError::LinkLost { samples, reason }) => {
            (samples, Err(ConnectorError::Transport(reason)), true)
        }
        Err(e @ ConnectorError::Unsupported(_)) => (Vec::new(), Err(e), false),
        Err(e) => {
            let error = e.to_string();
            let bad = points.iter().map(|point| failed_sample(protocol, device, point, &error)).collect();
            (bad, Err(e), false)
        }
    }
}

/// The bad sample of a point a heartbeat read could not read.
fn failed_sample(protocol: &'static str, device: &str, point: &PointRef, error: &str) -> Sample {
    Sample {
        ts: OffsetDateTime::now_utc(),
        device: device.to_string(),
        protocol,
        point: point.id.clone(),
        mode: point.mode,
        datatype: point.datatype,
        value: None,
        raw: Vec::new(),
        raw_group: 1,
        quality: Quality::Bad,
        unit: point.unit.clone(),
        addr: serde_json::json!({}),
        seq: None,
        error: Some(error.to_string()),
        source_value: None,
        source_ts: None,
        replayed: false,
    }
}

/// Build the polling schedule, skipping points that are delivered by subscription and points
/// that are never read (write-only points and methods, §3.1).
fn build_schedule(
    config: &ConnectorConfig,
    subscribed: &HashSet<(usize, String)>,
) -> Vec<ScheduleEntry> {
    let now = Instant::now();
    let mut schedule = Vec::new();
    for (device_index, device) in config.devices.iter().enumerate() {
        for point in &device.points {
            if subscribed.contains(&(device_index, point.id.clone())) || !is_read(point) {
                continue;
            }
            let interval = config.poll_interval(device, point);
            let mut point = point_ref(point, device.default_mode);
            point.interval = Some(interval);
            schedule.push(ScheduleEntry {
                device_index,
                point,
                interval,
                next_due: now,
            });
        }
    }
    schedule
}

/// The polling schedule after device `device_index` reconnected and re-subscribed: its points
/// are rebuilt and read now, together, while every other device's points keep their next poll.
/// Rebuilding them all from now re-timed every device on each reconnect -- an extra read out of
/// step with its interval, and a new grid from then on.
fn rebuild_schedule(
    old: &[ScheduleEntry],
    config: &ConnectorConfig,
    subscribed: &HashSet<(usize, String)>,
    device_index: usize,
) -> Vec<ScheduleEntry> {
    let kept: HashMap<(usize, &str), Instant> = old
        .iter()
        .filter(|e| e.device_index != device_index)
        .map(|e| ((e.device_index, e.point.id.as_str()), e.next_due))
        .collect();
    let mut schedule = build_schedule(config, subscribed);
    for entry in &mut schedule {
        if let Some(&due) = kept.get(&(entry.device_index, entry.point.id.as_str())) {
            entry.next_due = due;
        }
    }
    schedule
}

/// The devices with at least one pushed point, each with whether it also has polled points.
fn pushed_devices(
    subscribed: &HashSet<(usize, String)>,
    schedule: &[ScheduleEntry],
) -> Vec<(usize, bool)> {
    let pushed: BTreeSet<usize> = subscribed.iter().map(|(device, _)| *device).collect();
    pushed
        .into_iter()
        .map(|device| (device, schedule.iter().any(|e| e.device_index == device)))
        .collect()
}

/// What the runtime does about one [`Connector::check_subscription`] result.
#[derive(Debug, PartialEq)]
enum PushAction {
    /// The connector has no check: nothing to conclude.
    Unknown,
    /// A push-only device: the check is all that judges its link.
    Link { healthy: bool },
    /// A device that also has polled points. Its reads judge the link -- a live subscription
    /// voting too would flap the link while every polled point is bad, and a dead one while the
    /// reads succeed -- so a dead subscription is recovered on a backoff schedule of its own,
    /// which healthy reads do not cancel.
    Recover { dead: bool },
}

/// Forget push recovery for devices that no longer have pushed points. A device leaves
/// [`pushed_devices`] when a re-subscribe fails and its points fall back to polling; nothing
/// would clear its entry after that, so its healthy session would be torn down on every retry.
fn retain_pushed(
    pending: &mut HashMap<String, ReconnectEntry>,
    config: &ConnectorConfig,
    pushed: &[(usize, bool)],
) {
    pending.retain(|device, _| {
        pushed
            .iter()
            .any(|(index, _)| config.devices.get(*index).is_some_and(|d| &d.name == device))
    });
}

/// Pure so the decision is unit-testable.
fn push_action(result: &Result<(), ConnectorError>, polled: bool) -> PushAction {
    match (result, polled) {
        (Err(ConnectorError::Unsupported(_)), _) => PushAction::Unknown,
        (result, false) => PushAction::Link { healthy: result.is_ok() },
        (result, true) => PushAction::Recover { dead: result.is_err() },
    }
}

/// Ask a subscribe-capable connector for push delivery, device by device. Points configured
/// with `subscribe = false` are excluded and stay on the polling schedule, as does every point
/// of a device whose `subscribe()` call does not succeed. Returns the set of
/// `(device_index, point_id)` now delivered via push.
/// Returns the points now delivered by push, and the devices whose `subscribe` FAILED: those
/// have points the module may not be able to poll, so the caller puts them on the reconnect
/// schedule rather than leaving them with no delivery path at all.
async fn setup_subscriptions(
    connector: &mut Box<dyn Connector>,
    config: &ConnectorConfig,
    subscribe_capable: bool,
    sink: &SampleSink,
    limits: Limits,
) -> (HashSet<(usize, String)>, Vec<String>) {
    let mut subscribed = HashSet::new();
    let mut failed = Vec::new();
    if !subscribe_capable {
        return (subscribed, failed);
    }
    for (device_index, device) in config.devices.iter().enumerate() {
        if subscribe_device(
            connector,
            config,
            device_index,
            device,
            sink,
            limits,
            &mut subscribed,
        )
        .await
        .is_err()
        {
            failed.push(device.name.clone());
        }
    }
    (subscribed, failed)
}

/// Arm push delivery for ONE device, recording its points in `subscribed` on success and
/// removing them on failure (so they fall back to the polling schedule).
///
/// Separate from [`setup_subscriptions`] because a device that reconnects has to be
/// re-subscribed on its own: its monitored items died with the old session, while its
/// siblings' are still live and must not be created twice.
async fn subscribe_device(
    connector: &mut Box<dyn Connector>,
    config: &ConnectorConfig,
    device_index: usize,
    device: &crate::config::DeviceConfig,
    sink: &SampleSink,
    limits: Limits,
    subscribed: &mut HashSet<(usize, String)>,
) -> Result<(), ConnectorError> {
    {
        let points = push_points(connector.as_ref(), config, device);
        if points.is_empty() {
            return Ok(());
        }
        // Drop any stale entries first: on a re-subscribe these points are currently marked
        // as pushed, and if the call below fails they must go back to being polled rather
        // than stay off the schedule with no subscription behind them.
        for p in &points {
            subscribed.remove(&(device_index, p.id.clone()));
        }
        match bounded(
            limits,
            "subscribe",
            connector.subscribe(&device.name, &points, sink.clone()),
        )
        .await
        {
            Ok(()) => {
                info!(device = %device.name, points = points.len(), "subscribed (push delivery)");
                for p in &points {
                    subscribed.insert((device_index, p.id.clone()));
                }
            }
            Err(ConnectorError::Unsupported(_)) => {
                // The module polls these points instead, which is a complete delivery path.
                debug!(device = %device.name, "subscribe unsupported; polling");
            }
            Err(e) => {
                // Falling back to polling is only a fallback for a module that can also poll
                // these points. One that delivers them by push alone (`pushes_point`) has
                // nothing behind them once the subscription fails: `read_points` drops them,
                // so they would never produce a sample again, while the device's other points
                // keep the link green and nothing retries. Report it so the caller can put the
                // device on the reconnect schedule.
                warn!(device = %device.name, "subscribe failed: {e}");
                return Err(e);
            }
        }
    }
    Ok(())
}

/// Whether the runtime reads `point` at all: polls it, subscribes to it, reads it for a
/// heartbeat. A write-only point and a method never sample (§3.1, §5.2).
fn is_read(point: &crate::config::PointConfig) -> bool {
    Access::parse(point.access.as_deref()).can_read()
}

/// The points of `device` to ask `connector` to push: those not configured `subscribe = false`
/// that the module delivers by push ([`Connector::pushes_point`]), and only points that are read
/// at all. Everything else that is read stays on the polling schedule. Each carries its effective sampling interval as the sampling hint
/// ([`ConnectorConfig::sampling_interval`]).
fn push_points(
    connector: &dyn Connector,
    config: &ConnectorConfig,
    device: &crate::config::DeviceConfig,
) -> Vec<PointRef> {
    // `subscribe = false` is honoured as written: it means "poll this instead". A module with
    // points it can only push must REJECT the combination in its own configuration validation
    // rather than have the runtime quietly override the operator (the SNMP connector does, for
    // notification points) -- overriding an explicit setting here would be worse than the
    // silent drop it was meant to prevent.
    device
        .points
        .iter()
        .filter(|p| p.subscribe.unwrap_or(true) && is_read(p))
        .map(|p| {
            let mut r = point_ref(p, device.default_mode);
            r.interval = Some(config.sampling_interval(device, p));
            r
        })
        .filter(|r| connector.pushes_point(&device.name, r))
        .collect()
}

/// Per-point `meta` lookup, keyed by `(device name, point id)`; injected into every published
/// sample envelope so flows can apply per-signal behaviour without their own config.
/// Per-point configuration echoed into every sample envelope beyond what the driver produces:
/// the free-form `meta` table and the declared `access` (so consumers can tell writable
/// points — parameters — apart without the configuration file).
#[derive(Clone, Debug)]
struct PointExtras {
    meta: Option<serde_json::Value>,
    access: Access,
    /// The device's declared `type` (§3.1). Per device rather than per point, but carried here
    /// so one lookup answers everything the envelope needs.
    device_type: Option<String>,
    /// The point's value map (§4.3) and the datatype it maps from.
    map: Option<ValueMap>,
    datatype: Option<DataType>,
}

type MetaIndex = HashMap<(String, String), PointExtras>;

fn build_meta_index(config: &ConnectorConfig) -> MetaIndex {
    let mut index = HashMap::new();
    for device in &config.devices {
        for point in &device.points {
            index.insert(
                (device.name.clone(), point.id.clone()),
                PointExtras {
                    meta: point.meta.clone(),
                    access: Access::parse(point.access.as_deref()),
                    device_type: device.device_type.clone().filter(|t| !t.is_empty()),
                    map: point.value_map(),
                    datatype: point.datatype,
                },
            );
        }
    }
    index
}

/// A sample with its point's value map (§4.3) applied: the one place the runtime maps a reading,
/// ahead of the reporting policy, so the policy, the topic and every consumer see the mapped
/// value. Samples of points without a map pass through untouched.
fn map_sample(mut sample: Sample, meta_index: &MetaIndex) -> Sample {
    if let Some(PointExtras { map: Some(map), datatype, .. }) =
        meta_index.get(&(sample.device.clone(), sample.point.clone()))
    {
        apply_map(&mut sample, map, *datatype);
    }
    sample
}

/// Map one sample's value through `map` (§4.3). The value before mapping becomes `source_value`;
/// a value the map has no output for turns the sample `bad`, with an error naming the point and
/// the value — a mapping failure, not a failed read, so callers judge the link on the reading
/// as the connector returned it. Samples without a value (bad reads, raw points) are untouched.
pub fn apply_map(sample: &mut Sample, map: &ValueMap, datatype: Option<DataType>) {
    if sample.mode != Mode::Typed {
        return;
    }
    let Some(value) = sample.value.take() else {
        return;
    };
    match map.apply(&value, datatype) {
        Ok(mapped) => sample.value = Some(mapped),
        Err(e) => {
            sample.quality = Quality::Bad;
            sample.error = Some(format!("point {}: {e}", sample.point));
        }
    }
    sample.source_value = Some(value);
}

/// The declared `type` of one configured device (§3.1), if it has one. Used verbatim: the
/// loader normalised and validated it (`library::expand`), so trimming here — and only here —
/// would make the link status spell the type differently from the samples and the set names.
fn device_type_of<'a>(config: &'a ConnectorConfig, device: &str) -> Option<&'a str> {
    config
        .devices
        .iter()
        .find(|d| d.name == device)
        .and_then(|d| d.device_type.as_deref())
        .filter(|t| !t.is_empty())
}

/// The sample envelope as published: the contract envelope plus the point's `meta` (if any)
/// and its `access`.
fn envelope_with_meta(sample: &Sample, meta_index: &MetaIndex) -> serde_json::Value {
    let mut envelope = sample.to_envelope();
    if let Some(extras) = meta_index.get(&(sample.device.clone(), sample.point.clone())) {
        if let Some(meta) = &extras.meta {
            envelope["meta"] = meta.clone();
        }
        envelope["access"] = serde_json::Value::String(extras.access.as_str().into());
        if let Some(device_type) = &extras.device_type {
            envelope["type"] = serde_json::Value::String(device_type.clone());
        }
    }
    envelope
}

/// The most pushed samples one pass of the main loop takes from the sink before it publishes
/// what they made and looks at its other work.
const SINK_PASS: usize = 1024;

/// Sleep until `deadline`, or forever when there is none.
async fn sleep_until(deadline: Option<Instant>) {
    match deadline {
        Some(at) => tokio::time::sleep_until(at.into()).await,
        None => std::future::pending().await,
    }
}

/// Where the readings the reporting policy lets through go: one sample envelope each, or in
/// measurement output (§5.5) the point table, which publishes measurements, and a sample only for
/// the points flows read.
struct Publisher {
    protocol: String,
    seq_counters: HashMap<(String, String), u64>,
    batcher: Option<Batcher>,
    outbox: Vec<Message>,
}

impl Publisher {
    /// The publisher for `config`; `previous` hands over what measurement output has already
    /// published (the units), so a reload does not publish it again.
    fn new(protocol: &str, config: &ConnectorConfig, previous: Option<Publisher>) -> Self {
        let batcher = match Output::of(config) {
            Output::Single => None,
            Output::Group => Some(Batcher::new(
                config,
                Instant::now(),
                previous.and_then(|p| p.batcher),
            )),
        };
        Publisher {
            protocol: protocol.to_string(),
            seq_counters: HashMap::new(),
            batcher,
            outbox: Vec::new(),
        }
    }

    async fn reading(&mut self, client: &Mqtt, sample: &mut Sample, meta_index: &MetaIndex) {
        let Some(batcher) = self.batcher.as_mut() else {
            publish_sample(client, &self.protocol, sample, &mut self.seq_counters, meta_index, false).await;
            return;
        };
        let routing = batcher.offer(sample, Instant::now(), &mut self.outbox);
        self.send(client).await;
        if routing.sample {
            publish_sample(client, &self.protocol, sample, &mut self.seq_counters, meta_index, routing.measured)
                .await;
        }
    }

    /// The end of a pass: publish the measurements grouped by time.
    async fn end_of_pass(&mut self, client: &Mqtt) {
        if let Some(batcher) = self.batcher.as_mut() {
            batcher.end_of_pass(&mut self.outbox);
            self.send(client).await;
        }
    }

    fn next_deadline(&self) -> Option<Instant> {
        self.batcher.as_ref().and_then(Batcher::next_deadline)
    }

    /// Publish the frames that have ended and the samples that are due.
    async fn due(&mut self, client: &Mqtt) {
        if let Some(batcher) = self.batcher.as_mut() {
            batcher.due(Instant::now(), OffsetDateTime::now_utc(), &mut self.outbox);
            self.send(client).await;
        }
    }

    /// Publish every open measurement, before the point table is rebuilt or the connector stops.
    async fn flush_all(&mut self, client: &Mqtt) {
        if let Some(batcher) = self.batcher.as_mut() {
            batcher.flush_all(&mut self.outbox);
            self.send(client).await;
        }
    }

    /// The device's link went down or its push delivery failed its check (`true`), or it is
    /// healthy again: its slots leave the samples while it is stale.
    fn set_stale(&mut self, device: &str, stale: bool) {
        if let Some(batcher) = self.batcher.as_mut() {
            batcher.set_stale(device, stale, Instant::now());
        }
    }

    async fn send(&mut self, client: &Mqtt) {
        for message in self.outbox.drain(..) {
            if message.retain {
                if let Err(e) = publish_retained(client, &message.topic, message.payload).await {
                    warn!("failed to publish {}: {e}", message.topic);
                }
                continue;
            }
            if !client.is_online() {
                // As a sample: a reading of the moment, not queued for a broker that is away.
                continue;
            }
            let publish = client.publish(&message.topic, QoS::AtMostOnce, false, message.payload);
            match tokio::time::timeout(PUBLISH_TIMEOUT, publish).await {
                Ok(Ok(())) => {}
                Ok(Err(e)) => error!("failed to publish a measurement: {e}"),
                Err(_) => warn!(
                    "dropping a measurement on {}: the MQTT client did not take it within {}s",
                    message.topic,
                    PUBLISH_TIMEOUT.as_secs()
                ),
            }
        }
    }
}

/// Stamp the per-point sequence number and publish one sample. Shared by the polling loop and
/// the subscription channel so both paths get identical seq/meta/topic handling. `measured`
/// marks a sample whose reading measurement output also published as a series (§5.5).
async fn publish_sample(
    client: &Mqtt,
    protocol: &str,
    sample: &mut Sample,
    seq_counters: &mut HashMap<(String, String), u64>,
    meta_index: &MetaIndex,
    measured: bool,
) {
    let counter = seq_counters
        .entry((sample.device.clone(), sample.point.clone()))
        .or_insert(0);
    *counter += 1;
    sample.seq = Some(*counter);
    if !client.is_online() {
        // With the broker unreachable a queued sample cannot be sent, and it would take the room
        // the state messages need in the client's request queue (see `publish_retained`). A
        // sample is a reading of the moment: it is dropped, and the gap shows in `seq`.
        return;
    }
    let topic = format!(
        "te/device/{}/ot/{}/sample/{}",
        sample.device, protocol, sample.point
    );
    let mut envelope = envelope_with_meta(sample, meta_index);
    if measured {
        envelope["measured"] = serde_json::Value::Bool(true);
    }
    let payload = envelope.to_string();
    let publish = client.publish(&topic, QoS::AtMostOnce, false, payload);
    match tokio::time::timeout(PUBLISH_TIMEOUT, publish).await {
        Ok(Ok(())) => {}
        Ok(Err(e)) => error!("failed to publish sample: {e}"),
        // The connection is gone but the event loop has not noticed yet (a half-open socket).
        Err(_) => warn!(
            "dropping a sample on {topic}: the MQTT client did not take it within {}s",
            PUBLISH_TIMEOUT.as_secs()
        ),
    }
}

/// Build a resolved [`PointRef`] from a configured point. Shared by the scheduler and by callers
/// (e.g. a CLI) that drive a connector's `read_points`/`execute` directly.
pub fn point_ref(point: &crate::config::PointConfig, device_default: Option<Mode>) -> PointRef {
    PointRef {
        id: point.id.clone(),
        mode: point.resolved_mode(device_default),
        datatype: point.datatype,
        endianness: Endianness::parse(point.endianness.as_deref()),
        word_order: WordOrder::parse(point.word_order.as_deref()),
        access: Access::parse(point.access.as_deref()),
        unit: point.unit.clone(),
        transform: point.transform.unwrap_or_default(),
        interval: point.poll_interval.as_deref().and_then(parse_duration),
    }
}

/// The request a connector's `write` receives for a write `request` to `device`: the point's
/// value map reversed (§4.3), then its transform inverted, see [`CommandRequest::to_raw_units`].
/// A device or point the configuration does not define, or a point that is not writable, passes
/// through unchanged for the connector to reject as usual (the C SDK checks access before the
/// map and the transform too).
pub fn raw_unit_request(
    config: &ConnectorConfig,
    device: &str,
    request: &CommandRequest,
) -> Result<CommandRequest, String> {
    let point = config
        .devices
        .iter()
        .find(|d| d.name == device)
        .and_then(|d| {
            d.points
                .iter()
                .find(|p| p.id == request.point)
                .map(|p| (p, point_ref(p, d.default_mode)))
                .filter(|(_, p)| p.access.can_write())
        });
    let Some((config_point, point)) = point else {
        return Ok(request.clone());
    };
    let unmapped = match (config_point.value_map(), &request.value) {
        (Some(map), Some(value)) if request.raw.is_none() && point.mode == Mode::Typed => {
            let device_value = map
                .invert(value, point.datatype)
                .map_err(|e| format!("point {}: {e}", point.id))?;
            CommandRequest {
                value: Some(device_value),
                value_repr: None,
                ..request.clone()
            }
        }
        _ => request.clone(),
    };
    unmapped.to_raw_units(&point)
}

/// The verb that calls a `call_method` point (§6).
pub const CALL_METHOD_VERB: &str = "call-method";

/// Whether `verb` is a device command this connector acts on: one its module advertises, or one
/// the runtime implements itself (`write-batch` on top of `write`, and `call-method`, which
/// answers for itself when the module cannot call methods). Any other verb is refused before
/// an `executing` (§6.1).
fn is_device_verb(caps: &Capabilities, verb: &str) -> bool {
    verb == CALL_METHOD_VERB
        || caps.command_verbs.iter().any(|v| v == verb)
        || (verb == "write-batch" && caps.command_verbs.iter().any(|v| v == "write"))
}

/// Configure `connector` with `config`, refusing a configuration with a `call_method` point when
/// the connector does not support the `call-method` verb (§3.3): such a point could never be
/// read, written or called. Every configure of a running or CLI connector goes through here.
pub fn configure(connector: &mut dyn Connector, config: &ConnectorConfig) -> Result<(), ConfigError> {
    let caps = connector.capabilities();
    if !caps.command_verbs.iter().any(|v| v == CALL_METHOD_VERB) {
        for device in &config.devices {
            if let Some(point) = device
                .points
                .iter()
                .find(|p| Access::parse(p.access.as_deref()) == Access::CallMethod)
            {
                return Err(ConfigError::Invalid(format!(
                    "device '{}': point '{}': the {} connector cannot call methods",
                    device.name, point.id, caps.protocol
                )));
            }
        }
    }
    connector.configure(config)
}

/// Execute a write `verb` for `request` (engineering units) on `connector`. The one place every
/// write path — the `write` and `write-batch` verbs and the CLI — maps engineering units to raw
/// units ([`raw_unit_request`]); the result echoes the value as requested (§6.2), not the raw
/// value the connector wrote.
pub async fn execute_write(
    connector: &mut dyn Connector,
    config: &ConnectorConfig,
    device: &str,
    verb: &str,
    request: &CommandRequest,
) -> Result<CommandResult, ConnectorError> {
    let raw = raw_unit_request(config, device, request).map_err(ConnectorError::Other)?;
    let mut result = connector.execute(&device.to_string(), verb, &raw).await?;
    if raw.value != request.value {
        result.value = request.value.clone();
    }
    Ok(result)
}

/// Who a message on the connector's command subscriptions is for (contract §6).
#[derive(Debug, PartialEq)]
enum CommandRoute<'a> {
    /// `te/device/<device>/ot/<protocol>/cmd/<verb>/<id>` for a device this instance's
    /// configuration defines.
    Device { device: &'a str, verb: &'a str },
    /// `te/device/main/service/<service>/ot/cmd/<verb>/<id>` for this instance's service.
    Service { verb: &'a str },
    /// Anything else — above all a command for a device this instance does not own. Left
    /// unanswered: every instance of the protocol on the broker receives it, and an "unknown
    /// device" failure from one that does not own it would race (and usually beat) the owner's
    /// real result.
    Elsewhere,
}

/// Route a command topic against the live configuration, so the devices an instance answers
/// for follow define-device/remove-device.
fn route_command<'a>(
    topic: &'a str,
    protocol: &str,
    service: &str,
    config: &ConnectorConfig,
) -> CommandRoute<'a> {
    let parts: Vec<&'a str> = topic.split('/').collect();
    match parts[..] {
        ["te", "device", device, "ot", p, "cmd", verb, _id] if p == protocol => {
            if config.devices.iter().any(|d| d.name == device) {
                CommandRoute::Device { device, verb }
            } else {
                CommandRoute::Elsewhere
            }
        }
        ["te", "device", "main", "service", s, "ot", "cmd", verb, _id] if s == service => {
            CommandRoute::Service { verb }
        }
        _ => CommandRoute::Elsewhere,
    }
}

#[allow(clippy::too_many_arguments)]
async fn handle_command(
    connector: &mut Box<dyn Connector>,
    client: &Mqtt,
    protocol: &str,
    service: &str,
    links: &mut LinkTracker,
    config: &mut ConnectorConfig,
    config_doc: &mut DocumentMut,
    config_path: &Path,
    cap_topic: &str,
    topic: &str,
    payload: &[u8],
    limits: Limits,
) -> Result<bool, BoxError> {
    let route = route_command(topic, protocol, service, config);
    let (device, verb) = match route {
        CommandRoute::Device { device, verb } => (device.to_string(), verb),
        CommandRoute::Service { verb } => (String::new(), verb),
        CommandRoute::Elsewhere => return Ok(false),
    };

    let json: serde_json::Value = match serde_json::from_slice(payload) {
        Ok(v) => v,
        Err(_) => return Ok(false), // empty/clearing message or junk
    };
    let status = json.get("status").and_then(|s| s.as_str()).unwrap_or("");
    if status != "init" {
        return Ok(false); // only act on new requests; ignore our own transitions
    }

    // Management verbs (§6.3) are handled generically by the runtime; they mutate and persist
    // the connector configuration, then live-reload the protocol module. That configuration
    // belongs to this instance alone, so they are accepted on its service topic only.
    let service_cmd = matches!(route, CommandRoute::Service { .. });
    if service_cmd && is_management_verb(verb) {
        return handle_management(
            connector, client, links, config, config_doc, config_path, cap_topic, topic, verb,
            &json, limits,
        )
        .await;
    }
    // A verb on the wrong kind of topic is refused rather than ignored: the topic already names
    // this instance as the only addressee, so the refusal cannot race another instance's answer.
    if service_cmd || is_management_verb(verb) {
        let reason = if service_cmd {
            format!(
                "'{verb}' is not a service command: only set-config, define-device and \
                 remove-device are; device commands go to \
                 te/device/<device>/ot/{protocol}/cmd/{verb}/<id>"
            )
        } else {
            format!(
                "management verb '{verb}' is addressed to the connector service: \
                 te/device/main/service/{service}/ot/cmd/{verb}/<id>"
            )
        };
        warn!(%verb, "command refused: {reason}");
        let failed = serde_json::json!({ "status": "failed", "reason": reason });
        publish_retained(client, topic, with_origin(failed, json.get("origin")).to_string())
            .await?;
        return Ok(false);
    }

    // `write-batch` (§6.4) is implemented once here on top of the module's `write`.
    if verb == "write-batch" {
        handle_write_batch(connector, client, config, topic, &device, &json, limits).await?;
        debug!(%device, %verb, "command handled");
        return Ok(false);
    }

    if verb == CALL_METHOD_VERB {
        handle_call_method(connector, client, config, topic, &device, &json, limits).await?;
        debug!(%device, %verb, "command handled");
        return Ok(false);
    }

    // A verb the module does not advertise is refused before anything happens (§6.1):
    // `failed` straight from `init`, with no `executing`, as the C runtime does.
    if !is_device_verb(&connector.capabilities(), verb) {
        let reason = format!("unsupported verb: {verb}");
        warn!(%device, %verb, "command refused: {reason}");
        let failed = serde_json::json!({ "status": "failed", "reason": reason });
        publish_retained(client, topic, with_origin(failed, json.get("origin")).to_string())
            .await?;
        return Ok(false);
    }

    let point = json
        .get("point")
        .and_then(|p| p.as_str())
        .unwrap_or_default()
        .to_string();
    let request = CommandRequest {
        point: point.clone(),
        value: json.get("value").cloned(),
        value_repr: json
            .get("value_repr")
            .and_then(|v| v.as_str())
            .map(|s| s.to_string()),
        raw: json.get("raw").and_then(|v| v.as_str()).map(|s| s.to_string()),
    };

    let origin = json.get("origin");

    // executing
    publish_retained(
        client,
        topic,
        with_origin(
            serde_json::json!({ "status": "executing", "point": point }),
            origin,
        )
        .to_string(),
    )
    .await?;

    let write = execute_write(connector.as_mut(), config, &device, verb, &request);
    match bounded(limits, "write", write).await {
        Ok(result) => {
            let mut obj = serde_json::Map::new();
            obj.insert("status".into(), serde_json::Value::String("successful".into()));
            obj.insert("point".into(), serde_json::Value::String(result.point));
            if let Some(v) = result.value {
                obj.insert("value".into(), v);
            }
            if let Some(r) = result.raw {
                obj.insert("raw".into(), serde_json::Value::String(r));
            }
            let payload = with_origin(serde_json::Value::Object(obj), origin);
            publish_retained(client, topic, payload.to_string()).await?;
        }
        Err(e) => {
            warn!(%device, %point, "{verb} failed: {e}");
            publish_retained(
                client,
                topic,
                with_origin(
                    serde_json::json!({
                        "status": "failed",
                        "point": point,
                        "reason": e.to_string()
                    }),
                    origin,
                )
                .to_string(),
            )
            .await?;
        }
    }
    debug!(%device, %verb, "command handled");
    Ok(false)
}

/// `call-method` (§6): `{"status":"init","point":...,"arguments":[...]}` -> executing ->
/// successful with the method's `outputs`, or failed. The runtime checks that the point is a
/// `call_method` point and that `arguments` is an array; the module converts and sends them.
/// Unlike a write, no transform or map applies: arguments and outputs are not point values.
async fn handle_call_method(
    connector: &mut Box<dyn Connector>,
    client: &Mqtt,
    config: &ConnectorConfig,
    topic: &str,
    device: &str,
    json: &serde_json::Value,
    limits: Limits,
) -> Result<(), BoxError> {
    let point = json
        .get("point")
        .and_then(|p| p.as_str())
        .unwrap_or_default()
        .to_string();
    let origin = json.get("origin");
    publish_retained(
        client,
        topic,
        with_origin(serde_json::json!({ "status": "executing", "point": point }), origin)
            .to_string(),
    )
    .await?;

    let result = match call_method_request(config, device, &point, json) {
        Ok(request) => {
            let device = device.to_string();
            let call = connector.execute(&device, CALL_METHOD_VERB, &request);
            bounded(limits, CALL_METHOD_VERB, call).await.map_err(|e| e.to_string())
        }
        Err(reason) => Err(reason),
    };
    let payload = match result {
        Ok(result) => serde_json::json!({
            "status": "successful",
            "point": point,
            "outputs": result.value.unwrap_or_else(|| serde_json::json!([])),
        }),
        Err(reason) => {
            warn!(%device, %point, "call-method failed: {reason}");
            serde_json::json!({ "status": "failed", "point": point, "reason": reason })
        }
    };
    publish_retained(client, topic, with_origin(payload, origin).to_string()).await
}

/// The module request for a `call-method` command, or why there is none: the point must be a
/// configured `call_method` point, and `arguments` (default none) an array. The arguments travel
/// in [`CommandRequest::value`].
pub fn call_method_request(
    config: &ConnectorConfig,
    device: &str,
    point: &str,
    json: &serde_json::Value,
) -> Result<CommandRequest, String> {
    let configured = config
        .devices
        .iter()
        .find(|d| d.name == device)
        .and_then(|d| d.points.iter().find(|p| p.id == point))
        .ok_or_else(|| {
            ConnectorError::UnknownPoint { device: device.to_string(), point: point.to_string() }
                .to_string()
        })?;
    if Access::parse(configured.access.as_deref()) != Access::CallMethod {
        return Err(format!("point {point} is not a method"));
    }
    let arguments = match json.get("arguments") {
        None => serde_json::json!([]),
        Some(a @ serde_json::Value::Array(_)) => a.clone(),
        Some(_) => return Err("arguments must be an array".into()),
    };
    Ok(CommandRequest { point: point.to_string(), value: Some(arguments), value_repr: None, raw: None })
}

/// Advertise the runtime-provided `write-batch` verb for every module that implements
/// `write` (the runtime executes the batch as a sequence of `write` calls).
fn augment_batch_caps(caps: &mut Capabilities) {
    if caps.command_verbs.iter().any(|v| v == "write")
        && !caps.command_verbs.iter().any(|v| v == "write-batch")
    {
        caps.command_verbs.push("write-batch".to_string());
    }
}

/// One entry of a `write-batch` request.
#[derive(Clone, Debug, PartialEq)]
pub struct BatchWrite {
    pub point: String,
    pub value: Option<serde_json::Value>,
    pub raw: Option<String>,
}

/// Parse the `writes` array of a `write-batch` request (§6.4). Each entry needs a `point`
/// and either a `value` (typed write) or `raw` (hex bytes); an empty batch is rejected so a
/// malformed request cannot "succeed" without touching the device.
pub fn parse_batch_writes(json: &serde_json::Value) -> Result<Vec<BatchWrite>, String> {
    let writes = json
        .get("writes")
        .and_then(|w| w.as_array())
        .ok_or_else(|| "write-batch request needs a `writes` array".to_string())?;
    if writes.is_empty() {
        return Err("write-batch request has no writes".into());
    }
    let mut out = Vec::with_capacity(writes.len());
    for (i, w) in writes.iter().enumerate() {
        let point = w
            .get("point")
            .and_then(|p| p.as_str())
            .filter(|p| !p.is_empty())
            .ok_or_else(|| format!("writes[{i}] has no `point`"))?
            .to_string();
        let value = w.get("value").cloned().filter(|v| !v.is_null());
        let raw = w.get("raw").and_then(|r| r.as_str()).map(String::from);
        if value.is_none() && raw.is_none() {
            return Err(format!("writes[{i}] ({point}) has neither `value` nor `raw`"));
        }
        out.push(BatchWrite { point, value, raw });
    }
    Ok(out)
}

/// Execute a `write-batch`: the writes run sequentially in request order through the
/// module's `write` verb and stop at the first failure (later points are left untouched).
/// The result carries one entry per attempted write so a requester can tell what was
/// applied before a failure.
async fn handle_write_batch(
    connector: &mut Box<dyn Connector>,
    client: &Mqtt,
    config: &ConnectorConfig,
    topic: &str,
    device: &str,
    json: &serde_json::Value,
    limits: Limits,
) -> Result<(), BoxError> {
    let origin = json.get("origin");
    let writes = match parse_batch_writes(json) {
        Ok(w) => w,
        Err(reason) => {
            warn!(%device, "write-batch refused: {reason}");
            publish_retained(
                client,
                topic,
                with_origin(
                    serde_json::json!({ "status": "failed", "reason": reason, "results": [] }),
                    origin,
                )
                .to_string(),
            )
            .await?;
            return Ok(());
        }
    };
    let points: Vec<&str> = writes.iter().map(|w| w.point.as_str()).collect();
    publish_retained(
        client,
        topic,
        with_origin(
            serde_json::json!({ "status": "executing", "points": points }),
            origin,
        )
        .to_string(),
    )
    .await?;

    let mut results: Vec<serde_json::Value> = Vec::with_capacity(writes.len());
    let mut failure: Option<String> = None;
    for w in &writes {
        let request = CommandRequest {
            point: w.point.clone(),
            value: w.value.clone(),
            value_repr: None,
            raw: w.raw.clone(),
        };
        let write = execute_write(connector.as_mut(), config, device, "write", &request);
        match bounded(limits, "write", write).await {
            Ok(result) => {
                let mut obj = serde_json::Map::new();
                obj.insert("point".into(), serde_json::Value::String(result.point));
                obj.insert("status".into(), serde_json::Value::String("successful".into()));
                if let Some(v) = result.value {
                    obj.insert("value".into(), v);
                }
                if let Some(r) = result.raw {
                    obj.insert("raw".into(), serde_json::Value::String(r));
                }
                results.push(serde_json::Value::Object(obj));
            }
            Err(e) => {
                let reason = format!("write to {} failed: {e}", w.point);
                warn!(%device, "write-batch failed: {reason}");
                results.push(serde_json::json!({
                    "point": w.point,
                    "status": "failed",
                    "reason": reason,
                }));
                failure = Some(reason);
                break;
            }
        }
    }
    let payload = with_origin(batch_result(failure, results), origin);
    publish_retained(client, topic, payload.to_string()).await?;
    Ok(())
}

/// Echo the request's `origin` (§6.4) into a transition the connector publishes for that
/// command.
///
/// The command topic is retained and holds exactly ONE message, so `executing` and then the
/// result overwrite the request that carried `origin` — a consumer that starts (or restarts)
/// afterwards replays the terminal state alone. Carrying the correlation data forward is what
/// lets it still tell which parameter set an acknowledged write belongs to, rather than
/// guessing the default one and retaining a fragment under a name no definition matches.
fn with_origin(
    mut payload: serde_json::Value,
    origin: Option<&serde_json::Value>,
) -> serde_json::Value {
    if let (Some(origin), Some(obj)) = (origin, payload.as_object_mut()) {
        obj.insert("origin".into(), origin.clone());
    }
    payload
}

/// Shape the terminal `write-batch` envelope: `successful` with every result, or `failed`
/// with the first failure's reason and the results up to and including it.
pub fn batch_result(failure: Option<String>, results: Vec<serde_json::Value>) -> serde_json::Value {
    match failure {
        None => serde_json::json!({ "status": "successful", "results": results }),
        Some(reason) => serde_json::json!({
            "status": "failed",
            "reason": reason,
            "results": results,
        }),
    }
}

/// The protocol-neutral management verbs the SDK runtime implements for every connector.
fn is_management_verb(verb: &str) -> bool {
    matches!(verb, "set-config" | "define-device" | "remove-device")
}

/// Advertise the SDK-provided management verbs in the connector's capability descriptor.
fn augment_management_caps(caps: &mut Capabilities) {
    for verb in ["set-config", "define-device", "remove-device"] {
        if !caps.command_verbs.iter().any(|v| v == verb) {
            caps.command_verbs.push(verb.to_string());
        }
    }
    if !caps.features.iter().any(|f| f == "management") {
        caps.features.push("management".to_string());
    }
}

/// The retained capability descriptor payload (§7): the module's declared capabilities plus
/// the configured points' human-readable labels and named parameter keys.
///
/// Both are static per point, so they belong in this one retained message rather than in every
/// sample — but they come from the *configuration*, unlike everything else here, so this has to
/// be rebuilt and republished whenever a management command changes it.
fn capability_payload(
    caps: &Capabilities,
    config: &ConnectorConfig,
    endpoints: Option<serde_json::Value>,
) -> String {
    let mut json = caps.to_json();
    let labels = crate::descriptor::point_labels(config);
    if !labels.is_empty() {
        json["point_labels"] = serde_json::Value::Array(labels);
    }
    let keys = crate::descriptor::parameter_keys(config);
    if !keys.is_empty() {
        json["parameter_keys"] = serde_json::Value::Array(keys);
    }
    let methods = crate::descriptor::methods(config);
    if !methods.is_empty() {
        json["methods"] = serde_json::Value::Array(methods);
    }
    if let Some(reports) = crate::descriptor::reports(config) {
        json["reports"] = reports;
    }
    if let Some(outputs) = crate::measure::describe(config) {
        json["outputs"] = outputs;
    }
    // Concurrent reads (§5.6): each endpoint with its devices and its budget.
    if let Some(endpoints) = endpoints {
        json["endpoints"] = endpoints;
    }
    json.to_string()
}

/// Handle a management command: patch the config document, validate, persist, and live-reload.
/// Returns `Ok(true)` when the configuration changed (so the caller rebuilds the schedule).
#[allow(clippy::too_many_arguments)]
async fn handle_management(
    connector: &mut Box<dyn Connector>,
    client: &Mqtt,
    links: &mut LinkTracker,
    config: &mut ConnectorConfig,
    config_doc: &mut DocumentMut,
    config_path: &Path,
    cap_topic: &str,
    topic: &str,
    verb: &str,
    json: &serde_json::Value,
    limits: Limits,
) -> Result<bool, BoxError> {
    // Every transition echoes the request's `origin` (§6.4): a bridge completing the command on
    // the entity it was issued for reads it back from the retained result, since the service
    // topic does not name that entity.
    let origin = json.get("origin");
    publish_retained(
        client,
        topic,
        with_origin(serde_json::json!({ "status": "executing" }), origin).to_string(),
    )
    .await?;

    // Build a candidate document and validate it parses into a typed config.
    let candidate = {
        let mut doc = config_doc.clone();
        match apply_management(verb, json, &mut doc) {
            Ok(()) => doc,
            Err(e) => {
                publish_failed(client, topic, &e, origin).await?;
                return Ok(false);
            }
        }
    };
    // Resolve the candidate the same way the loader does, so a device that only references
    // point libraries (§3.4) is validated with its points expanded. The document itself keeps
    // the `points_from` reference: persisting it must never bake a library's points into the
    // user's file.
    let candidate_text = candidate.to_string();
    // A command may name a point library, never a path: see `reject_path_references`. Judged
    // against the document as it stood, so only a reference the command itself introduced is
    // refused — and refused before the resolver runs, so the path is never opened and no
    // filesystem detail reaches the command result.
    if let Err(e) = crate::library::reject_path_references(&config_doc.to_string(), &candidate_text)
    {
        publish_failed(client, topic, &e, origin).await?;
        return Ok(false);
    }
    // Nor may it set what names local files or relaxes security (the connector's list).
    if let Err(e) = crate::library::reject_local_only_settings(
        &config_doc.to_string(),
        &candidate_text,
        connector.local_only_settings(),
    ) {
        publish_failed(client, topic, &e, origin).await?;
        return Ok(false);
    }
    let new_config: ConnectorConfig = match crate::library::resolve(
        &candidate_text,
        crate::library::config_base_dir(config_path),
    ) {
        Ok(c) => c,
        Err(e) => {
            publish_failed(
                client,
                topic,
                &format!("resulting config is invalid: {e}"),
                origin,
            )
            .await?;
            return Ok(false);
        }
    };

    // Validate against the protocol module before committing.
    if let Err(e) = configure(connector.as_mut(), &new_config) {
        let _ = connector.configure(config); // restore previous good state
        publish_failed(client, topic, &format!("configure failed: {e}"), origin).await?;
        return Ok(false);
    }

    // Persist the new document (best effort: the running state is already updated).
    if let Err(e) = persist_config(config_path, &candidate) {
        warn!("failed to persist config to {}: {e}", config_path.display());
    }
    *config_doc = candidate;
    commit_config(connector, client, links, config, new_config, cap_topic, limits).await?;

    publish_retained(
        client,
        topic,
        with_origin(serde_json::json!({ "status": "successful" }), origin).to_string(),
    )
    .await?;
    info!(%verb, "management command applied");
    Ok(true)
}

/// Install a configuration the protocol module has already accepted (`configure` succeeded):
/// replace the running one, republish the capability descriptor, and reconnect every device with
/// it, republishing their link status. Shared by management commands and reloads.
async fn commit_config(
    connector: &mut Box<dyn Connector>,
    client: &Mqtt,
    links: &mut LinkTracker,
    config: &mut ConnectorConfig,
    new_config: ConnectorConfig,
    cap_topic: &str,
    limits: Limits,
) -> Result<(), BoxError> {
    *config = new_config;

    // Republish the capability descriptor: its `point_labels` (§7) are derived from the
    // configuration, which just changed, and the retained message would otherwise describe the
    // configuration as it was at startup — labels for points that are gone, none for a device
    // just defined. Everything else in it is a property of the build and unchanged, so this is
    // cheap and idempotent.
    let mut caps = connector.capabilities();
    augment_management_caps(&mut caps);
    augment_batch_caps(&mut caps);
    let endpoints = Budgets::new(config, |d| connector.endpoint(&d.to_string())).describe();
    publish_retained(client, cap_topic, capability_payload(&caps, config, Some(endpoints))).await?;

    // Reconnect with the new configuration and republish link status.
    let _ = bounded(limits, "disconnect", connector.disconnect()).await;
    match bounded(limits, "connect", connector.connect()).await {
        Ok(reports) => links.publish_reports(client, &reports, config).await?,
        Err(e) => {
            warn!("reconnect after reconfigure failed: {e}");
            // The retained link status must still describe the configuration now running — its
            // type and point list (§8) — and nothing else republishes it until a device changes
            // status: otherwise the twin keeps the points this reload removed. The recorded
            // statuses are republished as they are, with a fresh `since`; a device the failed
            // connect left unreachable is corrected by its next poll.
            links.republish(client, config).await?;
        }
    }
    Ok(())
}

/// What a reload ([`run_until_reloadable`]) did.
#[derive(Debug, PartialEq, Eq)]
enum Reloaded {
    /// The file resolves to the configuration already running: nothing was touched.
    Unchanged,
    /// The file could not be used; the running configuration was kept.
    Kept,
    /// The new configuration was applied in place.
    Applied,
    /// The change needs the connector restarted with it (see [`needs_restart`]).
    Restart,
}

/// A change the running connector cannot adopt in place: its MQTT client id, last will and
/// command subscriptions are named after the service and the protocol, the protocol selects the
/// module, the client is connected to one broker, and the host's stall watchdog takes its limit
/// when the connector starts — the effective one ([`ConnectorConfig::stall_limit`]), so a new
/// `operation_timeout` that raises it counts and a respelt `stall_timeout` does not. The C
/// runtime draws the same line (`needs_restart` in runtime.c).
fn needs_restart(running: &ConnectorConfig, new: &ConnectorConfig) -> bool {
    running.connector.protocol != new.connector.protocol
        || running.connector.service_name() != new.connector.service_name()
        || running.mqtt != new.mqtt
        || running.stall_limit() != new.stall_limit()
}

/// Re-read the connector's config file and apply what changed, keeping the running configuration
/// when the file cannot be used. A file that resolves to the running configuration — point
/// libraries included — leaves everything untouched, so a reload meant for another connector's
/// file does not reconnect this one's devices.
#[allow(clippy::too_many_arguments)]
async fn reload_from_file(
    connector: &mut Box<dyn Connector>,
    client: &Mqtt,
    links: &mut LinkTracker,
    config: &mut ConnectorConfig,
    config_doc: &mut DocumentMut,
    config_path: &Path,
    cap_topic: &str,
    limits: Limits,
) -> Reloaded {
    let path = config_path.display();
    let loaded = std::fs::read_to_string(config_path)
        .map_err(|e| format!("cannot read {path}: {e}"))
        .and_then(|text| {
            let doc = text
                .parse::<DocumentMut>()
                .map_err(|e| format!("{path}: {e}"))?;
            let base_dir = crate::library::config_base_dir(config_path);
            let new_config =
                crate::library::resolve(&text, base_dir).map_err(|e| format!("{path}: {e}"))?;
            Ok((doc, new_config))
        });
    let (doc, new_config) = match loaded {
        Ok(loaded) => loaded,
        Err(e) => {
            error!("reload: {e}; keeping the running configuration");
            return Reloaded::Kept;
        }
    };
    if needs_restart(config, &new_config) {
        info!(
            "reload: {path} changes the service name, protocol, broker or stall timeout; \
             restarting the connector"
        );
        return Reloaded::Restart;
    }
    if new_config == *config {
        // The document is still taken: a later management command patches and persists it, and
        // must start from the file as it is now (its comments, say), not as it was loaded.
        *config_doc = doc;
        info!("reload: {path} is unchanged");
        return Reloaded::Unchanged;
    }
    if let Err(e) = configure(connector.as_mut(), &new_config) {
        let _ = connector.configure(config); // restore the running configuration
        error!("reload: {path}: configure failed: {e}; keeping the running configuration");
        return Reloaded::Kept;
    }
    *config_doc = doc;
    if let Err(e) =
        commit_config(connector, client, links, config, new_config, cap_topic, limits).await
    {
        warn!("reload: {path}: {e}");
    }
    info!("reload: applied {path}");
    Reloaded::Applied
}

async fn publish_failed(
    client: &Mqtt,
    topic: &str,
    reason: &str,
    origin: Option<&serde_json::Value>,
) -> Result<(), BoxError> {
    warn!("management command failed: {reason}");
    let failed = serde_json::json!({ "status": "failed", "reason": reason });
    publish_retained(client, topic, with_origin(failed, origin).to_string()).await
}

/// Dispatch a management verb onto the configuration document.
fn apply_management(
    verb: &str,
    json: &serde_json::Value,
    doc: &mut DocumentMut,
) -> Result<(), String> {
    match verb {
        "set-config" => apply_set_config(json, doc),
        "define-device" => apply_define_device(json, doc),
        "remove-device" => apply_remove_device(json, doc),
        other => Err(format!("unsupported management verb '{other}'")),
    }
}

/// `set-config`: deep-merge `config` into the section named by `target`.
fn apply_set_config(json: &serde_json::Value, doc: &mut DocumentMut) -> Result<(), String> {
    let target = json
        .get("target")
        .and_then(|t| t.as_str())
        .ok_or("set-config requires a 'target'")?;
    let patch = json
        .get("config")
        .and_then(|c| c.as_object())
        .ok_or("set-config requires a 'config' object")?;
    // The service name addresses this connector's management commands (§6.3) and the protocol
    // selects its module: a running instance cannot take either from a command.
    if target == "connector" {
        if let Some(key) = ["service_name", "protocol"]
            .into_iter()
            .find(|key| patch.contains_key(*key))
        {
            return Err(format!(
                "set-config cannot change connector.{key}: edit the configuration file and \
                 restart the connector"
            ));
        }
    }
    let root = doc.as_table_mut();

    if let Some(name) = target.strip_prefix("device:") {
        let devices = root
            .get_mut("device")
            .and_then(Item::as_array_of_tables_mut)
            .ok_or("no devices are configured")?;
        let table = (0..devices.len())
            .find(|&i| {
                devices
                    .get(i)
                    .and_then(|t| t.get("name"))
                    .and_then(|v| v.as_str())
                    == Some(name)
            })
            .and_then(|i| devices.get_mut(i))
            .ok_or_else(|| format!("device '{name}' not found"))?;
        merge_object_into_table(table, patch)
    } else if matches!(target, "connector" | "mqtt" | "connection") {
        let item = root
            .entry(target)
            .or_insert_with(|| Item::Table(Table::new()));
        let table = item
            .as_table_mut()
            .ok_or_else(|| format!("config section '{target}' is not a table"))?;
        merge_object_into_table(table, patch)
    } else {
        Err(format!(
            "unknown set-config target '{target}' (expected connector, mqtt, connection or device:<name>)"
        ))
    }
}

/// `define-device`: insert or replace a `[[device]]` entry by name.
fn apply_define_device(json: &serde_json::Value, doc: &mut DocumentMut) -> Result<(), String> {
    let device = json
        .get("device")
        .and_then(|d| d.as_object())
        .ok_or("define-device requires a 'device' object")?;
    let name = device
        .get("name")
        .and_then(|n| n.as_str())
        .ok_or("device requires a 'name'")?
        .to_string();
    let new_table = json_object_to_table(device)?;

    let devices = doc
        .as_table_mut()
        .entry("device")
        .or_insert_with(|| Item::ArrayOfTables(ArrayOfTables::new()))
        .as_array_of_tables_mut()
        .ok_or("'device' is not an array of tables")?;

    let existing = (0..devices.len()).find(|&i| {
        devices
            .get(i)
            .and_then(|t| t.get("name"))
            .and_then(|v| v.as_str())
            == Some(name.as_str())
    });
    match existing.and_then(|i| devices.get_mut(i)) {
        Some(slot) => *slot = new_table,
        None => devices.push(new_table),
    }
    Ok(())
}

/// `remove-device`: delete the named `[[device]]` entry.
fn apply_remove_device(json: &serde_json::Value, doc: &mut DocumentMut) -> Result<(), String> {
    let name = json
        .get("device")
        .and_then(|d| d.as_str())
        .ok_or("remove-device requires a 'device' name string")?;
    let devices = doc
        .as_table_mut()
        .get_mut("device")
        .and_then(Item::as_array_of_tables_mut)
        .ok_or("no devices are configured")?;
    let index = (0..devices.len()).find(|&i| {
        devices
            .get(i)
            .and_then(|t| t.get("name"))
            .and_then(|v| v.as_str())
            == Some(name)
    });
    match index {
        Some(i) => {
            devices.remove(i);
            Ok(())
        }
        None => Err(format!("device '{name}' not found")),
    }
}

/// Deep-merge a JSON object into a toml_edit table: nested objects merge into existing standard
/// sub-tables, otherwise (absent / inline / scalar) the key is replaced.
fn merge_object_into_table(
    table: &mut Table,
    patch: &serde_json::Map<String, serde_json::Value>,
) -> Result<(), String> {
    for (key, value) in patch {
        match value {
            serde_json::Value::Object(obj) => match table.get_mut(key) {
                Some(item) if item.is_table() => {
                    merge_object_into_table(item.as_table_mut().unwrap(), obj)?;
                }
                _ => {
                    table.insert(
                        key,
                        Item::Value(EditValue::InlineTable(json_object_to_inline(obj)?)),
                    );
                }
            },
            _ => {
                table.insert(key, Item::Value(json_value_to_edit(value)?));
            }
        }
    }
    Ok(())
}

/// Convert a JSON object into a standard toml_edit table; nested object arrays become
/// arrays-of-tables (e.g. `point`), nested objects become inline tables (e.g. `protocol_address`).
fn json_object_to_table(
    obj: &serde_json::Map<String, serde_json::Value>,
) -> Result<Table, String> {
    let mut table = Table::new();
    for (key, value) in obj {
        match value {
            serde_json::Value::Array(items)
                if !items.is_empty() && items.iter().all(serde_json::Value::is_object) =>
            {
                let mut aot = ArrayOfTables::new();
                for item in items {
                    aot.push(json_object_to_table(item.as_object().unwrap())?);
                }
                table.insert(key, Item::ArrayOfTables(aot));
            }
            _ => {
                table.insert(key, Item::Value(json_value_to_edit(value)?));
            }
        }
    }
    Ok(table)
}

fn json_object_to_inline(
    obj: &serde_json::Map<String, serde_json::Value>,
) -> Result<InlineTable, String> {
    let mut inline = InlineTable::new();
    for (key, value) in obj {
        inline.insert(key, json_value_to_edit(value)?);
    }
    Ok(inline)
}

fn json_value_to_edit(value: &serde_json::Value) -> Result<EditValue, String> {
    Ok(match value {
        serde_json::Value::Null => return Err("null values are not allowed in config".into()),
        serde_json::Value::Bool(b) => EditValue::from(*b),
        serde_json::Value::Number(n) => {
            if let Some(i) = n.as_i64() {
                EditValue::from(i)
            } else if let Some(f) = n.as_f64() {
                EditValue::from(f)
            } else {
                return Err(format!("unsupported number: {n}"));
            }
        }
        serde_json::Value::String(s) => EditValue::from(s.as_str()),
        serde_json::Value::Array(items) => {
            let mut array = toml_edit::Array::new();
            for item in items {
                array.push(json_value_to_edit(item)?);
            }
            EditValue::Array(array)
        }
        serde_json::Value::Object(obj) => EditValue::InlineTable(json_object_to_inline(obj)?),
    })
}

fn persist_config(path: &Path, doc: &DocumentMut) -> Result<(), String> {
    let text = doc.to_string();
    let tmp = path.with_extension("toml.tmp");
    std::fs::write(&tmp, text.as_bytes()).map_err(|e| format!("write {}: {e}", tmp.display()))?;
    std::fs::rename(&tmp, path).map_err(|e| format!("rename to {}: {e}", path.display()))?;
    Ok(())
}

async fn publish_links(
    client: &Mqtt,
    protocol: &str,
    reports: &[LinkReport],
    config: &ConnectorConfig,
) -> Result<(), BoxError> {
    for report in reports {
        let topic = format!("te/device/{}/ot/{}/status/link", report.device, protocol);
        let payload = link_payload(report, config, OffsetDateTime::now_utc());
        publish_retained(client, &topic, payload.to_string()).await?;
    }
    Ok(())
}

/// The retained link-status payload (§8). Pure, and the device `type` is looked up in the
/// configuration it is given, so it always describes the configuration the connector is
/// running right now — including one a management command (§6.3) has just installed.
fn link_payload(
    report: &LinkReport,
    config: &ConnectorConfig,
    now: OffsetDateTime,
) -> serde_json::Value {
    let mut obj = serde_json::Map::new();
    obj.insert(
        "status".into(),
        serde_json::Value::String(report.status.as_str().into()),
    );
    // The device's declared type (§3.1), so the registration flow can use it as the thin-edge
    // entity type and a consumer can name the device's parameter sets (§5.2) before any sample.
    if let Some(device_type) = device_type_of(config, &report.device) {
        obj.insert(
            "type".into(),
            serde_json::Value::String(device_type.to_string()),
        );
    }
    // Every point configured on the device, so a consumer keeping per-point state (the
    // parameter twin) can drop the ones a reload removed — a write-only point never samples, so
    // the absence of samples cannot tell it. Omitted for a device the configuration does not
    // know, which is "not listed" rather than "no points".
    if let Some(device) = config.devices.iter().find(|d| d.name == report.device) {
        let points = device
            .points
            .iter()
            .map(|p| serde_json::Value::String(p.id.clone()))
            .collect();
        obj.insert("points".into(), serde_json::Value::Array(points));
        // The device's free-form meta (§3.1), verbatim, so a flow can read per-device hints
        // such as meta.registration.device_marker.
        if let Some(meta @ serde_json::Value::Object(_)) = &device.meta {
            obj.insert("meta".into(), meta.clone());
        }
    }
    if report.status == LinkStatus::Connected {
        obj.insert("since".into(), serde_json::Value::String(format_rfc3339_ms(now)));
    }
    if let Some(reason) = &report.reason {
        obj.insert("reason".into(), serde_json::Value::String(reason.clone()));
    }
    if let Some(info) = &report.info {
        obj.insert("info".into(), info.clone());
    }
    serde_json::Value::Object(obj)
}

/// Restore what a clean MQTT session loses when the broker drops the connection: the command
/// subscriptions, and the retained service health, capability descriptor and link statuses.
#[allow(clippy::too_many_arguments)]
async fn restore_mqtt_session(
    client: &Mqtt,
    subscriptions: &[&str],
    health_topic: &str,
    cap_topic: &str,
    caps: &Capabilities,
    config: &ConnectorConfig,
    links: &LinkTracker,
    endpoints: serde_json::Value,
) -> Result<(), BoxError> {
    for filter in subscriptions {
        client.subscribe(*filter, QoS::AtLeastOnce).await?;
    }
    publish_health(client, health_topic, "up").await?;
    publish_retained(client, cap_topic, capability_payload(caps, config, Some(endpoints))).await?;
    links.republish(client, config).await
}

async fn publish_health(client: &Mqtt, topic: &str, status: &str) -> Result<(), BoxError> {
    let payload = serde_json::json!({
        "status": status,
        "time": format_rfc3339_ms(OffsetDateTime::now_utc())
    })
    .to_string();
    publish_retained(client, topic, payload).await
}

/// The MQTT client, and whether its broker is connected right now (kept up to date by the event
/// loop task in [`run_until_reloadable`]). It dereferences to the client, so publishing and
/// subscribing read as usual; what it adds is the connection state that decides how a publish
/// may wait.
struct Mqtt {
    client: AsyncClient,
    online: tokio::sync::watch::Receiver<bool>,
}

impl Mqtt {
    fn is_online(&self) -> bool {
        *self.online.borrow()
    }
}

impl std::ops::Deref for Mqtt {
    type Target = AsyncClient;

    fn deref(&self) -> &AsyncClient {
        &self.client
    }
}

/// Publish a retained state message: health, capability descriptor, link status, command status.
///
/// Every one of them goes through here, so none can hold up the main loop. While the broker is
/// unreachable rumqttc does not read its request queue, and an awaited publish would wait for the
/// broker once the queue is full — which one reload of a connector with more devices than the
/// queue has slots is enough for. So, offline, the message is queued if there is room and dropped
/// if not: reconnecting republishes the health, the capability descriptor and every link status
/// (`restore_mqtt_session`). Online, the wait is bounded (see [`PUBLISH_TIMEOUT`]).
async fn publish_retained(client: &Mqtt, topic: &str, payload: String) -> Result<(), BoxError> {
    if !client.is_online() {
        if let Err(e) = client.try_publish(topic, QoS::AtLeastOnce, true, payload) {
            debug!("not publishing {topic} while the MQTT broker is unreachable: {e}");
        }
        return Ok(());
    }
    let publish = client.publish(topic, QoS::AtLeastOnce, true, payload);
    match tokio::time::timeout(PUBLISH_TIMEOUT, publish).await {
        Ok(result) => result.map_err(|e| Box::new(e) as BoxError),
        Err(_) => {
            warn!(
                "publishing {topic} took longer than {}s; the MQTT connection looks lost",
                PUBLISH_TIMEOUT.as_secs()
            );
            Ok(())
        }
    }
}

/// Resolve the effective output mode of a point ignoring device default; small helper used by
/// modules that want the same logic without the SDK config types.
pub fn resolve_mode(mode: Option<Mode>, device_default: Option<Mode>) -> Mode {
    mode.or(device_default).unwrap_or(Mode::Typed)
}

#[cfg(test)]
mod tests {
    use super::*;

    const BASE: &str = r#"
[connector]
protocol = "modbus"
poll_interval = "2s"
log_level = "info"

[mqtt]
host = "127.0.0.1"
port = 1883

[connection.serial]
baudrate = 9600
parity = "N"
stopbits = 2
databits = 8

[[device]]
name = "plc-1"
protocol_address = { transport = "tcp", host = "127.0.0.1", port = 502, unit_id = 1 }
default_mode = "typed"

  [[device.point]]
  id = "temp"
  datatype = "float32"
  address = { table = "holding", address = 7, count = 2 }
"#;

    fn doc() -> DocumentMut {
        BASE.parse::<DocumentMut>().unwrap()
    }

    /// Apply a verb and return the resulting typed config (asserting it stays valid).
    fn apply(verb: &str, json: serde_json::Value) -> (DocumentMut, ConnectorConfig) {
        let mut d = doc();
        apply_management(verb, &json, &mut d).expect("apply ok");
        let cfg: ConnectorConfig = toml::from_str(&d.to_string()).expect("valid config");
        (d, cfg)
    }

    /// `define-device` with only connection information and a library reference is what a
    /// discovery script (mDNS and friends) publishes for an instance of a known device type.
    /// The persisted document must keep the reference: baking the library's points into the
    /// user's file would undo the decoupling on the first management command.
    #[test]
    fn define_device_persists_a_point_library_reference_not_its_points() {
        let dir = std::env::temp_dir().join(format!("tdot-rt-library-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(dir.join("points.d/modbus")).unwrap();
        std::fs::write(
            dir.join("points.d/modbus/acme-meter.toml"),
            "[library]\nprotocol = \"modbus\"\n\n[[point]]\nid = \"from_library\"\n\
             datatype = \"uint16\"\naddress = { table = \"holding\", address = 9, count = 1 }\n",
        )
        .unwrap();

        let mut d = BASE
            .replace(
                "[connector]",
                &format!(
                    "[connector]\npoint_library_path = [\"{}\"]",
                    dir.join("points.d").display()
                ),
            )
            .parse::<DocumentMut>()
            .unwrap();
        apply_management(
            "define-device",
            &serde_json::json!({
                "device": {
                    "name": "plc-2",
                    "protocol_address": { "transport": "tcp", "host": "10.0.0.2", "port": 502, "unit_id": 1 },
                    "points_from": ["acme-meter"],
                }
            }),
            &mut d,
        )
        .expect("apply ok");

        let text = d.to_string();
        assert!(text.contains(r#"points_from = ["acme-meter"]"#), "reference persisted: {text}");
        assert!(
            !text.contains("from_library"),
            "the library's points must NOT be written into the config: {text}"
        );

        // ...and resolving that same document is what the runtime hands the protocol module.
        let cfg = crate::library::resolve(&text, &dir).expect("resolves");
        let plc2 = cfg.devices.iter().find(|d| d.name == "plc-2").expect("plc-2");
        assert_eq!(plc2.points.len(), 1);
        assert_eq!(plc2.points[0].id, "from_library");

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn set_config_patches_connector_section() {
        let (_d, cfg) = apply(
            "set-config",
            serde_json::json!({ "target": "connector", "config": { "poll_interval": "5s" } }),
        );
        assert_eq!(cfg.connector.poll_interval, "5s");
        // unrelated fields preserved
        assert_eq!(cfg.connector.log_level, "info");
    }

    #[test]
    fn set_config_deep_merges_serial_defaults() {
        let (d, _cfg) = apply(
            "set-config",
            serde_json::json!({ "target": "connection", "config": { "serial": { "baudrate": 19200 } } }),
        );
        let text = d.to_string();
        assert!(text.contains("baudrate = 19200"), "baudrate patched: {text}");
        // sibling serial keys are retained by the deep merge
        assert!(text.contains("parity"), "parity retained: {text}");
    }

    #[test]
    fn set_config_patches_named_device() {
        let (_d, cfg) = apply(
            "set-config",
            serde_json::json!({
                "target": "device:plc-1",
                "config": { "poll_interval": "10s", "sampling_interval": "500ms" }
            }),
        );
        let dev = cfg.devices.iter().find(|d| d.name == "plc-1").unwrap();
        assert_eq!(dev.poll_interval.as_deref(), Some("10s"));
        assert_eq!(dev.sampling_interval.as_deref(), Some("500ms"));
        // existing points untouched
        assert_eq!(dev.points.len(), 1);
    }

    /// The service name addresses the connector's management commands and the protocol selects
    /// its module, so neither can be changed by a command while the connector runs.
    #[test]
    fn set_config_cannot_change_the_connector_identity() {
        for key in ["service_name", "protocol"] {
            let mut config = serde_json::Map::new();
            config.insert(key.to_string(), "other".into());
            let request = serde_json::json!({ "target": "connector", "config": config });
            let mut d = doc();
            let err = apply_management("set-config", &request, &mut d).unwrap_err();
            assert!(err.contains(key), "{err}");
            assert_eq!(d.to_string(), BASE, "the document must be left untouched");
        }
    }

    /// A reload applies in place what the running connector can adopt, and restarts it only for
    /// what it cannot: its MQTT identity (service name, protocol, broker) and the stall timeout
    /// the host's watchdog took when it started.
    #[test]
    fn reload_restarts_only_for_what_cannot_change_in_place() {
        let running: ConnectorConfig = toml::from_str(BASE).unwrap();
        let edited = |from: &str, to: &str| -> ConnectorConfig {
            assert!(BASE.contains(from), "fixture lacks {from}");
            toml::from_str(&BASE.replace(from, to)).unwrap()
        };
        assert!(!needs_restart(&running, &running.clone()));
        assert!(!needs_restart(&running, &edited("poll_interval = \"2s\"", "poll_interval = \"9s\"")));
        assert!(!needs_restart(&running, &edited("address = 7", "address = 8")));
        assert!(!needs_restart(&running, &edited("log_level = \"info\"", "log_level = \"debug\"")));
        // A new sampling interval is applied in place: not a restart, but a change, so the
        // devices reconnect and their subscriptions are re-created with it.
        let sampling = edited("poll_interval = \"2s\"", "poll_interval = \"2s\"\nsampling_interval = \"200ms\"");
        assert!(!needs_restart(&running, &sampling));
        assert_ne!(running, sampling);

        let service = edited("protocol = \"modbus\"", "protocol = \"modbus\"\nservice_name = \"plant\"");
        assert!(needs_restart(&running, &service));
        assert!(needs_restart(&running, &edited("protocol = \"modbus\"", "protocol = \"opcua\"")));
        assert!(needs_restart(&running, &edited("port = 1883", "port = 1884")));
        let stall = edited("log_level = \"info\"", "log_level = \"info\"\nstall_timeout = \"5m\"");
        assert!(needs_restart(&running, &stall));
    }

    /// "Unchanged" is judged on the resolved configuration, so reloading after an edit that does
    /// not change what the connector does — a comment, say — touches nothing, while any real
    /// change does not compare equal.
    #[test]
    fn a_reload_sees_through_edits_that_change_nothing() {
        // `reload_from_file` asks two questions in order: `needs_restart`, then whether the new
        // configuration compares equal to the running one (`Reloaded::Unchanged`). Both are
        // asserted here -- comparing two `toml::from_str` results alone would only exercise the
        // toml crate and the derived `PartialEq`, not anything this module decides.
        let running: ConnectorConfig = toml::from_str(BASE).unwrap();
        let commented: ConnectorConfig =
            toml::from_str(&format!("# edited by the operator\n{BASE}")).unwrap();
        assert_eq!(running, commented, "a comment does not change the resolved configuration");
        assert!(!needs_restart(&running, &commented), "and it certainly does not restart it");

        let moved: ConnectorConfig =
            toml::from_str(&BASE.replace("address = 7", "address = 8")).unwrap();
        assert_ne!(running, moved, "a moved register is a real change");
        // ...but one applied in place: a changed point is not a reason to restart the connector.
        assert!(!needs_restart(&running, &moved));

        let renamed: ConnectorConfig =
            toml::from_str(&BASE.replace("protocol = \"modbus\"", "protocol = \"opcua\"")).unwrap();
        assert_ne!(running, renamed);
        assert!(needs_restart(&running, &renamed), "a different protocol does restart it");
    }

    #[test]
    fn set_config_unknown_target_rejected() {
        let mut d = doc();
        let err = apply_management(
            "set-config",
            &serde_json::json!({ "target": "bogus", "config": {} }),
            &mut d,
        )
        .unwrap_err();
        assert!(err.contains("unknown set-config target"), "{err}");
    }

    fn route<'a>(topic: &'a str, config: &ConnectorConfig) -> CommandRoute<'a> {
        route_command(topic, "modbus", "tedge-dot", config)
    }

    /// Every instance of a protocol receives every device command, and each must act only on
    /// the devices its own configuration defines — plus the management commands addressed to
    /// its own service. Everything else is another instance's to answer.
    #[test]
    fn commands_route_to_the_owning_instance_only() {
        let config: ConnectorConfig = toml::from_str(BASE).unwrap();
        assert_eq!(
            route("te/device/plc-1/ot/modbus/cmd/write/1", &config),
            CommandRoute::Device { device: "plc-1", verb: "write" }
        );
        assert_eq!(
            route("te/device/main/service/tedge-dot/ot/cmd/define-device/1", &config),
            CommandRoute::Service { verb: "define-device" }
        );
        for elsewhere in [
            // a device another instance owns
            "te/device/plc-2/ot/modbus/cmd/write/1",
            // the same device name under another protocol
            "te/device/plc-1/ot/opcua/cmd/write/1",
            // another instance's service
            "te/device/main/service/tedge-dot-2/ot/cmd/define-device/1",
            // not a command topic, or not exactly one
            "te/device/plc-1/ot/modbus/cmd/write",
            "te/device/plc-1/ot/modbus/cmd/write/1/2",
            "te/device/plc-1/ot/modbus/sample/temp",
            "te/device/main/service/tedge-dot/ot/capabilities",
            "te/device/main/service/tedge-dot/ot/cmd/define-device",
        ] {
            assert_eq!(route(elsewhere, &config), CommandRoute::Elsewhere, "{elsewhere}");
        }
    }

    /// Ownership is the live configuration: a device added by define-device routes to this
    /// instance from then on, and a removed one no longer does.
    #[test]
    fn command_routing_follows_the_configuration() {
        let topic = "te/device/plc-9/ot/modbus/cmd/write/1";
        let config: ConnectorConfig = toml::from_str(BASE).unwrap();
        assert_eq!(route(topic, &config), CommandRoute::Elsewhere);

        let (_, added) = apply(
            "define-device",
            serde_json::json!({ "device": {
                "name": "plc-9",
                "protocol_address": { "transport": "tcp", "host": "10.0.0.9", "port": 502, "unit_id": 1 },
                "point": [{ "id": "t", "datatype": "uint16",
                            "address": { "table": "holding", "address": 1, "count": 1 } }]
            }}),
        );
        assert_eq!(route(topic, &added), CommandRoute::Device { device: "plc-9", verb: "write" });

        let (_, removed) = apply("remove-device", serde_json::json!({ "device": "plc-1" }));
        let topic = "te/device/plc-1/ot/modbus/cmd/write/1";
        assert_eq!(route(topic, &removed), CommandRoute::Elsewhere);
    }

    #[test]
    fn define_device_appends_new_device() {
        let (_d, cfg) = apply(
            "define-device",
            serde_json::json!({ "device": {
                "name": "plc-9",
                "protocol_address": { "transport": "tcp", "host": "10.0.0.9", "port": 502, "unit_id": 2 },
                "default_mode": "typed",
                "point": [
                    { "id": "level", "datatype": "uint16", "address": { "table": "holding", "address": 1, "count": 1 } }
                ]
            }}),
        );
        assert_eq!(cfg.devices.len(), 2);
        let dev = cfg.devices.iter().find(|d| d.name == "plc-9").unwrap();
        assert_eq!(dev.points.len(), 1);
        assert_eq!(dev.points[0].id, "level");
    }

    #[test]
    fn define_device_replaces_existing_by_name() {
        let (_d, cfg) = apply(
            "define-device",
            serde_json::json!({ "device": {
                "name": "plc-1",
                "protocol_address": { "transport": "tcp", "host": "1.2.3.4", "port": 502, "unit_id": 1 },
                "point": [
                    { "id": "a", "datatype": "int16", "address": { "table": "holding", "address": 0, "count": 1 } },
                    { "id": "b", "datatype": "int16", "address": { "table": "holding", "address": 1, "count": 1 } }
                ]
            }}),
        );
        assert_eq!(cfg.devices.len(), 1, "replaced, not appended");
        assert_eq!(cfg.devices[0].points.len(), 2);
    }

    #[test]
    fn remove_device_deletes_entry() {
        let (_d, cfg) = apply("remove-device", serde_json::json!({ "device": "plc-1" }));
        assert!(cfg.devices.is_empty());
    }

    #[test]
    fn remove_unknown_device_rejected() {
        let mut d = doc();
        let err =
            apply_management("remove-device", &serde_json::json!({ "device": "nope" }), &mut d)
                .unwrap_err();
        assert!(err.contains("not found"), "{err}");
    }

    /// A subscribed point is deliberately OFF the polling schedule -- that is what makes push
    /// delivery push. The corollary is that anything which drops a point from `subscribed`
    /// MUST rebuild the schedule, or the point is delivered by nobody: not polled, and not
    /// pushed either. `subscribe_device` relies on this when it clears a device's entries
    /// before re-arming, so that a failed re-subscribe degrades to polling rather than to
    /// silence.
    #[test]
    fn a_point_is_scheduled_unless_it_is_subscribed() {
        let config: ConnectorConfig = toml::from_str(BASE).unwrap();

        let none = HashSet::new();
        let polled = build_schedule(&config, &none);
        assert_eq!(polled.len(), 1, "an unsubscribed point must be polled");
        assert_eq!(polled[0].point.id, "temp");

        let mut subscribed = HashSet::new();
        subscribed.insert((0usize, "temp".to_string()));
        assert!(
            build_schedule(&config, &subscribed).is_empty(),
            "a subscribed point must not also be polled (it would double-publish)"
        );

        // ...and dropping it from the set puts it straight back on the schedule.
        subscribed.remove(&(0usize, "temp".to_string()));
        assert_eq!(
            build_schedule(&config, &subscribed).len(),
            1,
            "a point that lost its subscription must fall back to polling"
        );
    }

    /// Only devices with pushed points are asked about their subscription, and the check has to
    /// know which of them also have polled points (those are judged by their reads).
    #[test]
    fn pushed_devices_are_those_with_subscribed_points() {
        let config: ConnectorConfig = toml::from_str(BASE).unwrap();
        assert!(pushed_devices(&HashSet::new(), &build_schedule(&config, &HashSet::new())).is_empty());

        let mut subscribed = HashSet::new();
        subscribed.insert((0usize, "temp".to_string()));
        let schedule = build_schedule(&config, &subscribed);
        assert_eq!(pushed_devices(&subscribed, &schedule), vec![(0, false)], "push-only device");

        // The same device with a point still on the schedule.
        let polled = build_schedule(&config, &HashSet::new());
        assert_eq!(pushed_devices(&subscribed, &polled), vec![(0, true)]);
    }

    /// A module stand-in that pushes only the points whose id starts with `trap`, like SNMP
    /// (notifications pushed, objects polled); `None` keeps the default (push everything).
    struct PushPrefix(Option<&'static str>);
    use crate::model::DeviceId;

    #[async_trait::async_trait]
    impl Connector for PushPrefix {
        fn configure(&mut self, _: &ConnectorConfig) -> Result<(), crate::connector::ConfigError> {
            Ok(())
        }
        fn capabilities(&self) -> crate::connector::Capabilities {
            crate::connector::Capabilities {
                protocol: "test",
                version: "0",
                modes: vec![Mode::Typed],
                datatypes: vec![],
                point_kinds: vec![],
                command_verbs: vec![],
                features: vec![],
                subscribe: true,
            }
        }
        fn pushes_point(&self, device: &DeviceId, point: &PointRef) -> bool {
            match self.0 {
                Some(prefix) => device == "plc-1" && point.id.starts_with(prefix),
                None => true,
            }
        }
        async fn connect(&mut self) -> Result<Vec<LinkReport>, ConnectorError> {
            Ok(vec![])
        }
        async fn read_points(&mut self, _: &DeviceId, _: &[PointRef]) -> Result<Vec<Sample>, ConnectorError> {
            Ok(vec![])
        }
        async fn disconnect(&mut self) -> Result<(), ConnectorError> {
            Ok(())
        }
    }

    const MIXED: &str = r#"
[connector]
protocol = "test"
poll_interval = "3s"

[[device]]
name = "plc-1"
protocol_address = { host = "127.0.0.1" }
  [[device.point]]
  id = "trap_link"
  datatype = "string"
  address = {}
  [[device.point]]
  id = "uptime"
  datatype = "uint32"
  address = {}
  [[device.point]]
  id = "trap_opted_out"
  datatype = "string"
  subscribe = false
  address = {}
"#;

    /// Only the points the module pushes are subscribed; the rest of the same device stays on
    /// the schedule, and the device is then one with both pushed and polled points. Without
    /// the hook every point is pushed, as before it existed.
    #[test]
    fn only_points_the_module_pushes_leave_the_schedule() {
        let config: ConnectorConfig = toml::from_str(MIXED).unwrap();
        let device = &config.devices[0];

        let pushed = push_points(&PushPrefix(Some("trap")), &config, device);
        let ids: Vec<&str> = pushed.iter().map(|p| p.id.as_str()).collect();
        assert_eq!(ids, ["trap_link"], "objects and opted-out points are not pushed");
        assert_eq!(pushed[0].interval, Some(Duration::from_secs(3)));

        let subscribed: HashSet<(usize, String)> =
            pushed.iter().map(|p| (0usize, p.id.clone())).collect();
        let schedule = build_schedule(&config, &subscribed);
        let polled: Vec<&str> = schedule.iter().map(|e| e.point.id.as_str()).collect();
        assert_eq!(polled, ["uptime", "trap_opted_out"]);
        assert_eq!(pushed_devices(&subscribed, &schedule), vec![(0, true)]);

        let everything = push_points(&PushPrefix(None), &config, device);
        let ids: Vec<&str> = everything.iter().map(|p| p.id.as_str()).collect();
        assert_eq!(ids, ["trap_link", "uptime"], "default: every point not opted out");
    }

    /// A write-only point and a method are never read (§3.1): neither polled nor offered for
    /// push, whatever `subscribe` says. Points that can be read are unaffected.
    #[test]
    fn points_that_cannot_be_read_are_neither_polled_nor_pushed() {
        let text = MIXED.to_string()
            + r#"
  [[device.point]]
  id = "setpoint"
  datatype = "int32"
  access = "read_write"
  address = {}
  [[device.point]]
  id = "setpoint_wo"
  datatype = "int32"
  access = "write"
  address = {}
  [[device.point]]
  id = "polled_wo"
  datatype = "int32"
  access = "write"
  subscribe = false
  address = {}
  [[device.point]]
  id = "reset"
  access = "call_method"
  address = {}
"#;
        let config: ConnectorConfig = toml::from_str(&text).unwrap();
        let device = &config.devices[0];

        let pushed = push_points(&PushPrefix(None), &config, device);
        let ids: Vec<&str> = pushed.iter().map(|p| p.id.as_str()).collect();
        assert_eq!(ids, ["trap_link", "uptime", "setpoint"]);

        let schedule = build_schedule(&config, &HashSet::new());
        let polled: Vec<&str> = schedule.iter().map(|e| e.point.id.as_str()).collect();
        assert_eq!(polled, ["trap_link", "uptime", "trap_opted_out", "setpoint"]);
    }

    /// A pushed point's hint is its effective sampling interval; `sampling_interval` never
    /// touches the polling schedule, so an opted-out point is still polled at its poll interval.
    #[test]
    fn sampling_interval_is_the_hint_of_pushed_points_only() {
        let text = MIXED
            .replace("poll_interval = \"3s\"", "poll_interval = \"3s\"\nsampling_interval = \"200ms\"")
            .replace("subscribe = false", "subscribe = false\n  poll_interval = \"10s\"");
        let config: ConnectorConfig = toml::from_str(&text).unwrap();
        let device = &config.devices[0];

        let pushed = push_points(&PushPrefix(Some("trap")), &config, device);
        assert_eq!(pushed[0].id, "trap_link");
        assert_eq!(pushed[0].interval, Some(Duration::from_millis(200)));

        let subscribed: HashSet<(usize, String)> =
            pushed.iter().map(|p| (0usize, p.id.clone())).collect();
        let schedule = build_schedule(&config, &subscribed);
        let intervals: Vec<(&str, Duration)> =
            schedule.iter().map(|e| (e.point.id.as_str(), e.interval)).collect();
        assert_eq!(
            intervals,
            [("uptime", Duration::from_secs(3)), ("trap_opted_out", Duration::from_secs(10))]
        );
    }

    /// A dead subscription must always lead to recovery. Only on a push-only device does the
    /// check judge the link: with polled points the reads do, and a dead subscription is
    /// recovered apart (were it to vote, the link would flap between the two every tick, and a
    /// healthy read would keep cancelling the reconnect). No check changes nothing.
    #[test]
    fn push_check_judges_the_link_only_of_push_only_devices() {
        let dead = Err(ConnectorError::Transport("session lost".into()));
        assert_eq!(push_action(&dead, false), PushAction::Link { healthy: false });
        assert_eq!(push_action(&Ok(()), false), PushAction::Link { healthy: true });
        assert_eq!(push_action(&dead, true), PushAction::Recover { dead: true });
        assert_eq!(push_action(&Ok(()), true), PushAction::Recover { dead: false });
        let unsupported = Err(ConnectorError::Unsupported("check_subscription".into()));
        assert_eq!(push_action(&unsupported, false), PushAction::Unknown);
        assert_eq!(push_action(&unsupported, true), PushAction::Unknown);
    }

    /// A device whose dead subscription was reconnected but could not be re-armed falls back to
    /// polling and so stops being checked: its pending push recovery must go with it, or the
    /// healthy device is reconnected on every retry (up to once a minute) indefinitely.
    #[test]
    fn push_recovery_ends_when_a_device_falls_back_to_polling() {
        let config: ConnectorConfig = toml::from_str(BASE).unwrap();
        let device = config.devices[0].name.clone();
        let mut pending = HashMap::new();
        pending.insert(device.clone(), ReconnectEntry::new());

        // Still pushed (alongside polled points): the recovery stays.
        retain_pushed(&mut pending, &config, &[(0, true)]);
        assert!(pending.contains_key(&device));

        // The re-subscribe failed, so the device is no longer among the pushed ones.
        let subscribed = HashSet::new();
        let pushed = pushed_devices(&subscribed, &build_schedule(&config, &subscribed));
        retain_pushed(&mut pending, &config, &pushed);
        assert!(pending.is_empty(), "a polled-only device keeps no push recovery");
    }

    #[test]
    fn point_meta_parsed_and_indexed() {
        let cfg: ConnectorConfig = toml::from_str(
            r#"
[connector]
protocol = "modbus"

[[device]]
name = "plc-1"
type = "acme-meter-v2"
protocol_address = { host = "127.0.0.1" }

  [[device.point]]
  id = "temp"
  datatype = "float32"
  address = { table = "holding", address = 7, count = 2 }
  meta = { on_change = true, min_interval = "5s", room = "boiler" }
"#,
        )
        .unwrap();
        let index = build_meta_index(&cfg);
        let extras = index.get(&("plc-1".to_string(), "temp".to_string())).unwrap();
        let meta = extras.meta.as_ref().unwrap();
        assert_eq!(extras.access, Access::Read);
        assert_eq!(extras.device_type.as_deref(), Some("acme-meter-v2"));
        assert_eq!(device_type_of(&cfg, "plc-1"), Some("acme-meter-v2"));
        assert_eq!(device_type_of(&cfg, "nope"), None);
        assert_eq!(meta["on_change"], serde_json::json!(true));
        assert_eq!(meta["min_interval"], serde_json::json!("5s"));
        assert_eq!(meta["room"], serde_json::json!("boiler"));
    }

    /// The retained link status carries the device type from the configuration the connector
    /// is running *now*. The regression this pins: the type used to be cached when the runtime
    /// started, so a `define-device` that added a typed device published its link status with
    /// no type at all — and that registration is retained, so the child device stayed a
    /// generic `<protocol>-device` for the mapper's lifetime.
    #[test]
    fn link_payload_carries_the_device_type_of_the_live_config() {
        const BASE: &str = r#"
[connector]
protocol = "modbus"

[[device]]
name = "plc-1"
type = "acme-meter-v2"
protocol_address = { host = "127.0.0.1" }

  [[device.point]]
  id = "temp"
  datatype = "float32"
  address = { table = "holding", address = 7, count = 2 }
"#;
        let mut config: ConnectorConfig = toml::from_str(BASE).unwrap();
        let report = LinkReport::new("plc-1".to_string(), LinkStatus::Connected, None);
        let now = OffsetDateTime::UNIX_EPOCH;

        let payload = link_payload(&report, &config, now);
        assert_eq!(payload["status"], serde_json::json!("connected"));
        assert_eq!(payload["type"], serde_json::json!("acme-meter-v2"));
        assert!(payload["since"].is_string());

        // A device the configuration does not (yet) know, and one that declares no type.
        let unknown = LinkReport::new("plc-9".to_string(), LinkStatus::Connected, None);
        assert!(link_payload(&unknown, &config, now).get("type").is_none());
        config.devices[0].device_type = None;
        assert!(link_payload(&report, &config, now).get("type").is_none());

        // What `define-device` does: the type of the newly configured device is published the
        // moment the reload republishes the link status, not on the next restart.
        let added: ConnectorConfig = toml::from_str(
            r#"
[connector]
protocol = "modbus"

[[device]]
name = "plc-7"
type = "acme-boiler-v2"
protocol_address = { host = "127.0.0.1" }

  [[device.point]]
  id = "temp"
  datatype = "float32"
  address = { table = "holding", address = 7, count = 2 }
"#,
        )
        .unwrap();
        let new_device = LinkReport::new("plc-7".to_string(), LinkStatus::Connected, None);
        assert_eq!(
            link_payload(&new_device, &added, now)["type"],
            serde_json::json!("acme-boiler-v2")
        );
    }

    /// A device's `meta` table reaches its link status verbatim, so the registration flow can
    /// read per-device hints from it; a device without one carries no `meta`.
    #[test]
    fn link_payload_echoes_the_device_meta() {
        const CONFIG: &str = r#"
[connector]
protocol = "modbus"

[[device]]
name = "plc-1"
protocol_address = { host = "127.0.0.1" }
meta = { registration = { device_marker = false }, site = "hall 3" }

[[device]]
name = "plc-2"
protocol_address = { host = "127.0.0.2" }
"#;
        let config: ConnectorConfig = toml::from_str(CONFIG).unwrap();
        let now = OffsetDateTime::UNIX_EPOCH;
        let plc1 = LinkReport::new("plc-1".to_string(), LinkStatus::Connected, None);
        let plc2 = LinkReport::new("plc-2".to_string(), LinkStatus::Connected, None);
        assert_eq!(
            link_payload(&plc1, &config, now)["meta"],
            serde_json::json!({ "registration": { "device_marker": false }, "site": "hall 3" })
        );
        assert!(link_payload(&plc2, &config, now).get("meta").is_none());
    }

    /// The retained link status lists the device's configured points, from the configuration
    /// running *now*, so a reload that removes a parameter lets the twin flow drop it. The
    /// regression this pins: the flow kept a removed writable point in its twin fragment, and
    /// Cumulocity sends the whole fragment back with every edit, so every update of that
    /// parameter set failed on the point the connector no longer had.
    #[test]
    fn link_payload_lists_the_points_of_the_live_config() {
        const CONFIG: &str = r#"
[connector]
protocol = "modbus"

[[device]]
name = "plc-1"
protocol_address = { host = "127.0.0.1" }

  [[device.point]]
  id = "setpoint"
  datatype = "uint16"
  access = "read_write"
  address = { table = "holding", address = 1, count = 1 }

  [[device.point]]
  id = "temp"
  datatype = "float32"
  address = { table = "holding", address = 7, count = 2 }
"#;
        let mut config: ConnectorConfig = toml::from_str(CONFIG).unwrap();
        let report = LinkReport::new("plc-1".to_string(), LinkStatus::Connected, None);
        let now = OffsetDateTime::UNIX_EPOCH;

        // Every point, readable or not, in configuration order.
        assert_eq!(
            link_payload(&report, &config, now)["points"],
            serde_json::json!(["setpoint", "temp"])
        );

        // What a reload does: the list follows the configuration it installed.
        config.devices[0].points.remove(0);
        assert_eq!(
            link_payload(&report, &config, now)["points"],
            serde_json::json!(["temp"])
        );

        // A device the configuration does not know is "not listed", never "no points": a
        // consumer would otherwise drop everything it holds for it.
        let unknown = LinkReport::new("plc-9".to_string(), LinkStatus::Connected, None);
        assert!(link_payload(&unknown, &config, now).get("points").is_none());
    }

    /// The point list makes the link status grow with its device. rumqttc refuses a publish
    /// over its 10 KiB default by dropping the connection, so a device of a few hundred points
    /// would have kept the whole connector disconnected: the limit is raised, and this pins that
    /// a large device still fits it.
    #[test]
    fn a_large_device_link_status_fits_the_mqtt_packet_limit() {
        let mut toml = String::from(
            "[connector]\nprotocol = \"modbus\"\n\n[[device]]\nname = \"plc-1\"\nprotocol_address = { host = \"127.0.0.1\" }\n",
        );
        for i in 0..2000 {
            toml.push_str(&format!(
                "[[device.point]]\nid = \"holding_register_{i:04}_value\"\ndatatype = \"uint16\"\naddress = {{ table = \"holding\", address = {i}, count = 1 }}\n"
            ));
        }
        let config: ConnectorConfig = toml::from_str(&toml).unwrap();
        let report = LinkReport::new("plc-1".to_string(), LinkStatus::Connected, None);
        let size = link_payload(&report, &config, OffsetDateTime::UNIX_EPOCH)
            .to_string()
            .len();
        assert!(size > 10 * 1024, "the case must exceed rumqttc's default: {size}");
        assert!(size < MQTT_MAX_PACKET_SIZE, "{size} bytes");
    }

    /// The runtime maps a sample (§4.3) ahead of the reporting policy: the envelope carries the
    /// mapped value and `source_value`; a value the map has no output for turns the sample bad
    /// while keeping `raw`, and samples without a value are untouched.
    #[test]
    fn samples_are_mapped_with_their_source_value() {
        let config: ConnectorConfig = toml::from_str(
            r#"
[connector]
protocol = "modbus"
[[device]]
name = "plc-1"
protocol_address = {}
  [[device.point]]
  id = "state"
  datatype = "uint16"
  address = {}
  map = { cases = [{ eq = 0, to = "stopped" }, { eq = 1, to = "running" }] }
"#,
        )
        .unwrap();
        let index = build_meta_index(&config);
        let sample = |value: Option<f64>, quality| Sample {
            ts: OffsetDateTime::UNIX_EPOCH,
            device: "plc-1".into(),
            protocol: "modbus",
            point: "state".into(),
            mode: Mode::Typed,
            datatype: Some(DataType::Uint16),
            value: value.map(crate::model::Value::Number),
            raw: vec![0x00, 0x01],
            raw_group: 2,
            quality,
            unit: None,
            addr: serde_json::Value::Null,
            seq: None,
            error: None,
            source_value: None,
            source_ts: None,
            replayed: false,
        };
        let env = envelope_with_meta(&map_sample(sample(Some(1.0), Quality::Good), &index), &index);
        assert_eq!(env["value"], serde_json::json!("running"));
        assert_eq!(env["value_repr"], serde_json::json!("string"));
        assert_eq!(env["datatype"], serde_json::json!("uint16"));
        assert_eq!(env["source_value"], serde_json::json!(1.0));
        assert_eq!(env["source_value_repr"], serde_json::json!("number"));

        let env = envelope_with_meta(&map_sample(sample(Some(3.0), Quality::Good), &index), &index);
        assert_eq!(env["quality"], serde_json::json!("bad"));
        assert_eq!(env["error"], serde_json::json!("point state: no mapping for value 3"));
        assert!(env.get("value").is_none());
        assert_eq!(env["source_value"], serde_json::json!(3.0));
        assert_eq!(env["raw"], serde_json::json!("0001"));

        let mut failed = sample(None, Quality::Bad);
        failed.error = Some("timeout".into());
        let env = envelope_with_meta(&map_sample(failed, &index), &index);
        assert_eq!(env["error"], serde_json::json!("timeout"));
        assert!(env.get("source_value").is_none());
    }

    #[test]
    fn envelope_carries_point_meta() {
        let sample = Sample {
            ts: OffsetDateTime::UNIX_EPOCH,
            device: "plc-1".into(),
            protocol: "modbus",
            point: "temp".into(),
            mode: Mode::Typed,
            datatype: None,
            value: None,
            raw: vec![0x12, 0x34],
            raw_group: 2,
            quality: crate::model::Quality::Good,
            unit: None,
            addr: serde_json::Value::Null,
            seq: None,
            error: None,
            source_value: None,
            source_ts: None,
            replayed: false,
        };
        let mut index = HashMap::new();
        index.insert(
            ("plc-1".to_string(), "temp".to_string()),
            PointExtras {
                meta: Some(serde_json::json!({ "on_change": true })),
                access: Access::ReadWrite,
                device_type: Some("acme-meter-v2".into()),
                map: None,
                datatype: None,
            },
        );
        let env = envelope_with_meta(&sample, &index);
        assert_eq!(env["meta"]["on_change"], serde_json::json!(true));
        assert_eq!(env["access"], serde_json::json!("read_write"));
        // The device type (§3.1): what a consumer needs to name the point's parameter set
        // without the configuration file (§5.2).
        assert_eq!(env["type"], serde_json::json!("acme-meter-v2"));
        // a sample of an unindexed point has neither meta, access nor type
        let env2 = envelope_with_meta(&sample, &HashMap::new());
        assert!(env2.get("meta").is_none());
        assert!(env2.get("access").is_none());
        assert!(env2.get("type").is_none());
    }

    #[test]
    fn schedule_skips_subscribed_points() {
        let cfg: ConnectorConfig = toml::from_str(BASE).unwrap();
        let none = HashSet::new();
        assert_eq!(build_schedule(&cfg, &none).len(), 1);
        let mut subscribed = HashSet::new();
        subscribed.insert((0usize, "temp".to_string()));
        assert_eq!(build_schedule(&cfg, &subscribed).len(), 0);
    }

    #[test]
    fn schedule_resolves_point_interval() {
        let cfg: ConnectorConfig = toml::from_str(BASE).unwrap();
        let schedule = build_schedule(&cfg, &HashSet::new());
        // connector poll_interval = "2s" flows into the resolved PointRef interval
        assert_eq!(schedule[0].point.interval, Some(Duration::from_secs(2)));
    }

    /// A reconnect re-subscribes one device: its points are read now, together, and every other
    /// device keeps its next poll, so it is not re-timed by someone else's reconnect.
    #[test]
    fn a_reconnect_reschedules_only_its_own_device() {
        let cfg: ConnectorConfig = toml::from_str(
            r#"
[connector]
protocol = "opcua"
poll_interval = "10s"

[[device]]
name = "a"
protocol_address = {}

  [[device.point]]
  id = "x"
  datatype = "float64"
  address = {}

  [[device.point]]
  id = "pushed"
  datatype = "float64"
  address = {}

[[device]]
name = "b"
protocol_address = {}

  [[device.point]]
  id = "y"
  datatype = "float64"
  address = {}

  [[device.point]]
  id = "z"
  datatype = "float64"
  address = {}
"#,
        )
        .unwrap();
        // Before: `a`'s second point is pushed; every polled point is due in 7 s.
        let before: HashSet<(usize, String)> = [(0usize, "pushed".to_string())].into();
        let mut old = build_schedule(&cfg, &before);
        let later = Instant::now() + Duration::from_secs(7);
        for entry in &mut old {
            entry.next_due = later;
        }
        // `a` reconnects and its subscribe falls back to polling: both of its points are polled.
        let rebuilt = rebuild_schedule(&old, &cfg, &HashSet::new(), 0);
        let due = |device: usize, point: &str| {
            rebuilt
                .iter()
                .find(|e| e.device_index == device && e.point.id == point)
                .map(|e| e.next_due)
                .unwrap()
        };
        assert_eq!(rebuilt.len(), 4);
        assert_eq!(due(1, "y"), later, "b keeps its next poll");
        assert_eq!(due(1, "z"), later, "b keeps its next poll");
        assert!(due(0, "x") < later, "a is read now");
        assert_eq!(due(0, "x"), due(0, "pushed"), "a's points are read together");
    }

    /// One read time per `read_points` call (contract §5), and a source time wins over it.
    #[test]
    fn a_read_call_shares_one_time_unless_the_source_gives_one() {
        let source = OffsetDateTime::from_unix_timestamp(1_000).unwrap();
        let sample = |source_ts| Sample {
            ts: OffsetDateTime::UNIX_EPOCH,
            source_ts,
            replayed: false,
            device: "d".into(),
            protocol: "test",
            point: "p".into(),
            mode: Mode::Typed,
            datatype: None,
            value: None,
            raw: Vec::new(),
            raw_group: 1,
            quality: Quality::Good,
            unit: None,
            addr: serde_json::Value::Null,
            seq: None,
            error: None,
            source_value: None,
        };
        let before = OffsetDateTime::now_utc();
        let read = stamped(Ok(vec![sample(None), sample(None), sample(Some(source))])).unwrap();
        assert!(read[0].ts >= before);
        assert_eq!(read[0].ts, read[1].ts);
        assert_eq!(read[2].ts, source);
        let lost = stamped(Err(ConnectorError::LinkLost { samples: vec![sample(None)], reason: "x".into() }));
        let Err(ConnectorError::LinkLost { samples, .. }) = lost else { panic!() };
        assert!(samples[0].ts >= before);
    }

    #[test]
    fn reconnect_backoff_doubles_and_caps() {
        assert_eq!(next_backoff(RECONNECT_INITIAL), Duration::from_secs(2));
        assert_eq!(next_backoff(Duration::from_secs(2)), Duration::from_secs(4));
        assert_eq!(next_backoff(Duration::from_secs(40)), RECONNECT_MAX);
        assert_eq!(next_backoff(RECONNECT_MAX), RECONNECT_MAX);
    }

    #[test]
    fn link_transitions_follow_poll_health() {
        use LinkStatus::*;
        // healthy reads (re)connect from any non-connected state
        assert_eq!(next_link_state(Some(Connected), true), None);
        assert_eq!(next_link_state(Some(Degraded), true), Some(Connected));
        assert_eq!(next_link_state(Some(Disconnected), true), Some(Connected));
        assert_eq!(next_link_state(None, true), Some(Connected));
        // a fully-failing batch degrades a connected link, once
        assert_eq!(next_link_state(Some(Connected), false), Some(Degraded));
        assert_eq!(next_link_state(Some(Degraded), false), None);
        // a device that never connected stays disconnected
        assert_eq!(next_link_state(Some(Disconnected), false), None);
        assert_eq!(next_link_state(None, false), None);
    }

    /// A link lost part-way: the points read before it are published, and the poll fails as a
    /// transport error, so the link goes down although those points are good. Other results
    /// are passed through.
    #[test]
    fn a_link_lost_part_way_publishes_what_was_read_and_fails() {
        let good = Sample {
            ts: OffsetDateTime::UNIX_EPOCH,
            device: "plc".into(),
            protocol: "opcua",
            point: "p0".into(),
            mode: Mode::Typed,
            datatype: Some(DataType::Float64),
            value: Some(crate::model::Value::Number(1.0)),
            raw: vec![],
            raw_group: 0,
            quality: Quality::Good,
            unit: None,
            addr: serde_json::Value::Null,
            seq: None,
            error: None,
            source_value: None,
            source_ts: None,
            replayed: false,
        };
        let config: ConnectorConfig = toml::from_str(
            "[connector]\nprotocol = \"opcua\"\n[[device]]\nname = \"plc\"\nprotocol_address = {}\n\
             [[device.point]]\nid = \"p0\"\ndatatype = \"float64\"\naddress = {}\n\
             [[device.point]]\nid = \"p1\"\ndatatype = \"float64\"\naddress = {}\n",
        )
        .unwrap();
        let points: Vec<PointRef> =
            config.devices[0].points.iter().map(|p| point_ref(p, None)).collect();
        let (samples, failure, read) = split_link_lost(
            Err(ConnectorError::LinkLost {
                samples: vec![good.clone()],
                reason: "read failed: BadConnectionClosed".into(),
            }),
            "opcua",
            "plc",
            &points,
        );
        // The point not read was not looked at: nothing is published for it.
        assert_eq!(samples.len(), 1);
        assert_eq!(samples[0].point, "p0");
        assert!(read);
        assert_eq!(
            failure.unwrap_err().to_string(),
            "transport error: read failed: BadConnectionClosed"
        );

        let (samples, failure, read) = split_link_lost(Ok(vec![good]), "opcua", "plc", &points);
        assert_eq!(samples.len(), 1);
        assert!(failure.is_ok() && read);
        // A read that failed outright publishes every point bad (§5.1).
        let (samples, failure, read) =
            split_link_lost(Err(ConnectorError::Transport("gone".into())), "opcua", "plc", &points);
        assert_eq!(samples.len(), 2);
        assert!(samples.iter().all(|s| s.quality == Quality::Bad
            && s.device == "plc"
            && s.error.as_deref() == Some("transport error: gone")));
        assert!(!read);
        assert_eq!(failure.unwrap_err().to_string(), "transport error: gone");
    }

    #[test]
    fn an_unreadable_point_is_logged_when_it_fails_and_when_it_recovers() {
        let sample = |point: &str, error: Option<&str>| Sample {
            ts: OffsetDateTime::UNIX_EPOCH,
            device: "plc".into(),
            protocol: "modbus",
            point: point.into(),
            mode: Mode::Typed,
            datatype: Some(DataType::Uint16),
            value: error.is_none().then_some(crate::model::Value::Number(1.0)),
            raw: vec![],
            raw_group: 0,
            quality: if error.is_some() { Quality::Bad } else { Quality::Good },
            unit: None,
            addr: serde_json::Value::Null,
            seq: None,
            error: error.map(str::to_string),
            source_value: None,
            source_ts: None,
            replayed: false,
        };
        let lines = |health: &mut PointHealth, samples: &[Sample], batch| {
            health
                .changes("plc", samples, batch)
                .into_iter()
                .map(|(warning, point, line)| format!("{} {point}: {line}", if warning { "WARN" } else { "INFO" }))
                .collect::<Vec<_>>()
        };
        let mut health = PointHealth::default();
        let illegal = Some("illegal data address");
        let batch = [sample("a", None), sample("b", illegal)];
        // a point failing beside a readable one is a warning, once
        assert_eq!(lines(&mut health, &batch, true), ["WARN b: point unreadable: illegal data address"]);
        assert!(lines(&mut health, &batch, true).is_empty());
        // a different error is logged again
        let timeout = [sample("a", None), sample("b", Some("timeout"))];
        assert_eq!(lines(&mut health, &timeout, true), ["WARN b: point unreadable: timeout"]);
        // the whole device failing is the link's to report, and changes nothing here
        let down = [sample("a", Some("connection reset")), sample("b", Some("connection reset"))];
        assert!(lines(&mut health, &down, true).is_empty());
        // recovery is logged for the point that was unreadable, not for the device's outage
        let good = [sample("a", None), sample("b", None)];
        assert_eq!(lines(&mut health, &good, true), ["INFO b: point readable again"]);
        assert!(lines(&mut health, &good, true).is_empty());
        // a pushed sample is judged on its own
        assert_eq!(
            lines(&mut health, &[sample("c", Some("BadNodeIdUnknown"))], false),
            ["WARN c: point unreadable: BadNodeIdUnknown"]
        );
        // a new configuration forgets what was logged, so a point still failing is reported again
        health.clear();
        assert_eq!(lines(&mut health, &batch, true), ["WARN b: point unreadable: illegal data address"]);
    }

    #[test]
    fn link_reports_are_logged_with_their_reason() {
        use LinkStatus::*;
        let report = |status, reason: Option<&str>| LinkReport {
            device: "plc".into(),
            status,
            reason: reason.map(str::to_string),
            info: None,
        };
        let refused = report(Disconnected, Some("tcp connect failed: Connection refused"));
        let line = "link disconnected: tcp connect failed: Connection refused";
        // a device whose first connect fails is a warning naming the reason
        assert_eq!(link_log_line(None, &refused), Some((true, line.into())));
        // and so is a reload that leaves it failing
        assert_eq!(link_log_line(Some(Disconnected), &refused), Some((true, line.into())));
        assert_eq!(
            link_log_line(Some(Connected), &report(Degraded, None)),
            Some((true, "link degraded".into()))
        );
        // connecting is logged once, not on every reload of a healthy device
        let connected = Some((false, "link connected".into()));
        assert_eq!(link_log_line(None, &report(Connected, None)), connected);
        assert_eq!(link_log_line(Some(Disconnected), &report(Connected, None)), connected);
        assert_eq!(link_log_line(Some(Connected), &report(Connected, None)), None);
    }

    #[test]
    fn batch_writes_parse_typed_and_raw_entries() {
        let json = serde_json::json!({
            "status": "init",
            "writes": [
                { "point": "setpoint", "value": 21.5 },
                { "point": "mask", "raw": "00ff" }
            ]
        });
        let writes = parse_batch_writes(&json).unwrap();
        assert_eq!(writes.len(), 2);
        assert_eq!(writes[0].point, "setpoint");
        assert_eq!(writes[0].value, Some(serde_json::json!(21.5)));
        assert_eq!(writes[1].raw.as_deref(), Some("00ff"));
        assert_eq!(writes[1].value, None);
    }

    #[test]
    fn batch_writes_reject_malformed_requests() {
        let missing = serde_json::json!({ "status": "init" });
        assert!(parse_batch_writes(&missing).unwrap_err().contains("`writes`"));
        let empty = serde_json::json!({ "writes": [] });
        assert!(parse_batch_writes(&empty).unwrap_err().contains("no writes"));
        let no_point = serde_json::json!({ "writes": [{ "value": 1 }] });
        assert!(parse_batch_writes(&no_point).unwrap_err().contains("`point`"));
        let no_value = serde_json::json!({ "writes": [{ "point": "x" }] });
        assert!(parse_batch_writes(&no_value).unwrap_err().contains("neither"));
        let null_value = serde_json::json!({ "writes": [{ "point": "x", "value": null }] });
        assert!(parse_batch_writes(&null_value).is_err());
    }

    #[test]
    fn batch_result_shapes_success_and_failure() {
        let ok = batch_result(None, vec![serde_json::json!({ "point": "a", "status": "successful" })]);
        assert_eq!(ok["status"], "successful");
        assert_eq!(ok["results"].as_array().unwrap().len(), 1);
        let failed = batch_result(
            Some("write to b failed: boom".into()),
            vec![
                serde_json::json!({ "point": "a", "status": "successful" }),
                serde_json::json!({ "point": "b", "status": "failed", "reason": "write to b failed: boom" }),
            ],
        );
        assert_eq!(failed["status"], "failed");
        assert_eq!(failed["reason"], "write to b failed: boom");
        assert_eq!(failed["results"][1]["status"], "failed");
    }

    #[test]
    fn batch_caps_follow_write_support() {
        let mut caps = Capabilities {
            protocol: "x",
            version: "0",
            modes: vec![],
            datatypes: vec![],
            point_kinds: vec![],
            command_verbs: vec!["write".into()],
            features: vec![],
            subscribe: false,
        };
        augment_batch_caps(&mut caps);
        assert!(caps.command_verbs.iter().any(|v| v == "write-batch"));
        augment_batch_caps(&mut caps); // idempotent
        assert_eq!(caps.command_verbs.iter().filter(|v| *v == "write-batch").count(), 1);
        let mut read_only = caps.clone();
        read_only.command_verbs = vec![];
        augment_batch_caps(&mut read_only);
        assert!(read_only.command_verbs.is_empty());
    }

    /// The device verbs acted on (an `executing`, then a reporting reset) and the ones refused
    /// straight from `init` (§6.1): only what the module advertises, plus what the runtime
    /// implements itself.
    #[test]
    fn unadvertised_device_verbs_are_refused() {
        let caps = Capabilities {
            protocol: "modbus",
            version: "0",
            modes: vec![],
            datatypes: vec![],
            point_kinds: vec![],
            command_verbs: vec!["write".into(), "write-coil".into()],
            features: vec![],
            subscribe: false,
        };
        for verb in ["write", "write-coil", "write-batch", CALL_METHOD_VERB] {
            assert!(is_device_verb(&caps, verb), "{verb} is acted on");
        }
        for verb in ["rescan", "read", ""] {
            assert!(!is_device_verb(&caps, verb), "{verb} is refused");
        }
        let read_only = Capabilities { command_verbs: vec![], ..caps };
        assert!(!is_device_verb(&read_only, "write"));
        assert!(!is_device_verb(&read_only, "write-batch"), "no batch without write");
    }

    /// The published capability descriptor carries the configuration's parameter keys (§7) —
    /// what lets the flows map a key to its point before any sample — and adds nothing for a
    /// configuration that names no key.
    #[test]
    fn heartbeat_reads_publish_failures_and_give_up_on_unreadable_points() {
        let config: ConnectorConfig = toml::from_str(
            r#"
[connector]
protocol = "opcua"
report = { on_change = true, max_interval = "1m" }

[[device]]
name = "srv"
protocol_address = {}

  [[device.point]]
  id = "temp"
  datatype = "float64"
  address = {}

  [[device.point]]
  id = "trap"
  datatype = "string"
  address = {}
"#,
        )
        .unwrap();
        let mut reporter = Reporter::new(&config);
        let points: Vec<PointRef> =
            config.devices[0].points.iter().map(|p| point_ref(p, None)).collect();

        // A transport failure is a bad sample per point, which is published: a dead source is
        // reported, not hidden behind the last good value.
        let failed = reporter.heartbeat_result(
            "opcua",
            "srv",
            &points,
            Err(ConnectorError::Transport("connection reset".into())),
        );
        assert_eq!(failed.len(), 2);
        assert!(failed.iter().all(|s| s.quality == Quality::Bad && s.error.is_some()));
        assert!(failed.into_iter().all(|s| !reporter.offer(s, &HashSet::new()).is_empty()));

        // A read that lost the link after `temp` keeps `temp`'s good reading (§5.1) and reports
        // only `trap`, which it never reached, as bad.
        let mut temp = failed_sample("opcua", "", &points[0], "");
        temp.quality = Quality::Good;
        temp.error = None;
        temp.value = Some(crate::model::Value::Number(21.5));
        let lost = reporter.heartbeat_result(
            "opcua",
            "srv",
            &points,
            Err(ConnectorError::LinkLost { samples: vec![temp], reason: "connection reset".into() }),
        );
        assert_eq!(lost.len(), 2);
        let by_point = |id: &str| lost.iter().find(|s| s.point == id).unwrap();
        assert_eq!(by_point("temp").quality, Quality::Good);
        assert_eq!(by_point("temp").value, Some(crate::model::Value::Number(21.5)));
        assert_eq!(by_point("temp").device, "srv");
        assert_eq!(by_point("trap").quality, Quality::Bad);
        assert!(by_point("trap").error.as_deref().is_some_and(|e| e.contains("connection reset")));

        // `Unsupported` (or no sample for a point) means the point cannot be read on demand.
        assert!(reporter
            .heartbeat_result("opcua", "srv", &points[1..], Err(ConnectorError::Unsupported("push only".into())))
            .is_empty());
        let key = ("srv".to_string(), "trap".to_string());
        let later = reporter.now() + Duration::from_secs(3600);
        assert!(!reporter.states.get_mut(&key).unwrap().due(later, true).read);
        let temp = ("srv".to_string(), "temp".to_string());
        assert!(reporter.states.get_mut(&temp).unwrap().due(later, true).read);
    }

    /// The reporting pass may be skipped until the reporter's bound (`Reporter::next`): the same
    /// random script of live and replayed readings, resets and push-state changes is run through
    /// two reporters over points with mixed policies, one forced to make a full pass on every
    /// tick (as before) and one that skips; both must publish the same readings at the same steps
    /// and ask for the same heartbeat reads.
    mod skipping_passes {
        use super::*;
        use proptest::prelude::*;

        const POLICIES: [&str; 8] = [
            "{ on_change = true }",
            "{ deadband = 1.5 }",
            "{ min_interval = \"800ms\" }",
            "{ max_interval = \"2s\" }",
            "{ on_change = true, debounce = \"300ms\" }",
            "{ on_change = true, min_interval = \"1s\", max_interval = \"3s\" }",
            "{ debounce = \"500ms\", min_interval = \"1500ms\", max_interval = \"4s\" }",
            "{ deadband = 1.5, debounce = \"200ms\", max_interval = \"2500ms\" }",
        ];
        const POINTS: usize = 4;
        /// The decisions of `decide`.
        const NO_DATA: usize = 1;
        const BAD_READING: usize = 2;

        #[derive(Clone, Debug)]
        enum Ev {
            Offer { point: usize, value: i8, bad: bool },
            /// A replayed reading; the source clock moves by `src_ms` first.
            Replay { point: usize, value: i8, src_ms: u16 },
            ResetAll,
            ResetDevice,
            TogglePushed(usize),
            Advance(u16),
        }

        fn events() -> impl Strategy<Value = Vec<Ev>> {
            prop::collection::vec(
                prop_oneof![
                    6 => (0..POINTS, -3i8..3, prop::bool::weighted(0.05))
                        .prop_map(|(point, value, bad)| Ev::Offer { point, value, bad }),
                    4 => (0..POINTS, -3i8..3, 1u16..4000)
                        .prop_map(|(point, value, src_ms)| Ev::Replay { point, value, src_ms }),
                    1 => Just(Ev::ResetAll),
                    1 => Just(Ev::ResetDevice),
                    1 => (0..POINTS).prop_map(Ev::TogglePushed),
                    8 => (1u16..1500).prop_map(Ev::Advance),
                ],
                1..200,
            )
        }

        fn reporter_for(policies: &[usize]) -> Reporter {
            let mut toml = String::from(
                "[connector]\nprotocol = \"opcua\"\n\n[[device]]\nname = \"srv\"\nprotocol_address = {}\n",
            );
            for (i, p) in policies.iter().enumerate() {
                toml.push_str(&format!(
                    "\n  [[device.point]]\n  id = \"p{i}\"\n  datatype = \"float64\"\n  address = {{}}\n  report = {}\n",
                    POLICIES[*p]
                ));
            }
            let config: ConnectorConfig = toml::from_str(&toml).unwrap();
            Reporter::new(&config)
        }

        /// A reading of `point`; `src` makes it a replayed one with that source time.
        fn reading(point: &PointRef, value: i8, bad: bool, src: Option<Duration>) -> Sample {
            Sample {
                ts: OffsetDateTime::UNIX_EPOCH,
                source_ts: src.map(|d| OffsetDateTime::UNIX_EPOCH + d),
                replayed: src.is_some(),
                device: "srv".to_string(),
                protocol: "opcua",
                point: point.id.clone(),
                mode: point.mode,
                datatype: point.datatype,
                value: (!bad).then_some(crate::model::Value::Number(value as f64)),
                raw: Vec::new(),
                raw_group: 1,
                quality: if bad { Quality::Bad } else { Quality::Good },
                unit: None,
                addr: serde_json::json!({}),
                seq: None,
                error: bad.then(|| "bad".to_string()),
                source_value: None,
            }
        }

        /// A decision both runs must take alike: a function of the step and the point only.
        /// `which` tells the decisions of one step apart (no data, bad reading).
        fn decide(step: usize, point: usize, one_in: usize, which: usize) -> bool {
            (step * 2654435761 + point * 40503 + which * 97).is_multiple_of(one_in)
        }

        fn replaying(reporter: &Reporter, point: usize) -> bool {
            let key = ("srv".to_string(), format!("p{point}"));
            reporter.states[&key].is_replaying()
        }

        /// What a run saw, besides its log: replays started, ended by a live reading, ended idle.
        #[derive(Default, Debug)]
        struct Seen {
            full_passes: usize,
            replays: usize,
            live_ends: usize,
            idle_ends: usize,
        }

        /// Run the script; `skipping` keeps the reporter's bound, otherwise every pass is full.
        /// Returns the log of what was published or asked for, one sorted batch per step.
        fn run(policies: &[usize], script: &[Ev], skipping: bool) -> (Vec<String>, Seen) {
            let mut reporter = reporter_for(policies);
            let refs: Vec<PointRef> = (0..POINTS)
                .map(|i| reporter.points[&("srv".to_string(), format!("p{i}"))].1.clone())
                .collect();
            let mut subscribed: HashSet<(usize, String)> = (0..POINTS).map(|i| (0, format!("p{i}"))).collect();
            let mut now = Duration::from_secs(1);
            let mut src = Duration::from_secs(5_000_000);
            let (mut log, mut seen) = (Vec::new(), Seen::default());
            for (step, ev) in script.iter().enumerate() {
                let mut batch: Vec<String> = Vec::new();
                match ev {
                    Ev::Advance(ms) => now += Duration::from_millis(*ms as u64),
                    Ev::Offer { point, value, bad } => {
                        if replaying(&reporter, *point) {
                            seen.live_ends += 1;
                        }
                        for s in reporter.offer_at(reading(&refs[*point], *value, *bad, None), now, &subscribed) {
                            batch.push(format!("offer {} {:?}", s.point, s.value));
                        }
                    }
                    Ev::Replay { point, value, src_ms } => {
                        if !replaying(&reporter, *point) {
                            seen.replays += 1;
                        }
                        src += Duration::from_millis(*src_ms as u64);
                        for s in reporter.offer_at(reading(&refs[*point], *value, false, Some(src)), now, &subscribed) {
                            batch.push(format!("replay {} {:?} {:?}", s.point, s.value, s.source_ts));
                        }
                    }
                    Ev::ResetAll => reporter.reset_all_at(now),
                    Ev::ResetDevice => reporter.reset_device_at("srv", now),
                    Ev::TogglePushed(point) => {
                        let key = (0, format!("p{point}"));
                        if !subscribed.remove(&key) {
                            subscribed.insert(key);
                        }
                        reporter.invalidate();
                    }
                }
                // The tick: a pass of the reporting policy, then the heartbeat reads it asks for.
                if !skipping {
                    reporter.next = Duration::ZERO;
                }
                if reporter.next <= now {
                    seen.full_passes += 1;
                }
                let was: Vec<bool> = (0..POINTS).map(|i| replaying(&reporter, i)).collect();
                let (held, reads) = reporter.due_at(now, &subscribed, &HashSet::new());
                seen.idle_ends += (0..POINTS).filter(|&i| was[i] && !replaying(&reporter, i)).count();
                for s in held {
                    batch.push(format!("held {} {:?} {:?}", s.point, s.value, s.source_ts));
                }
                for (device_index, points) in reads {
                    for point in points {
                        batch.push(format!("read {device_index} {}", point.id));
                        let k: usize = point.id[1..].parse().unwrap();
                        if decide(step, k, 6, NO_DATA) {
                            reporter.no_data("srv", &point.id);
                        } else {
                            let bad = decide(step, k, 9, BAD_READING);
                            let sample = reading(&refs[k], ((step / 5 + k * 3) % 4) as i8, bad, None);
                            for s in reporter.offer_at(sample, now, &subscribed) {
                                batch.push(format!("heartbeat {} {:?}", s.point, s.value));
                            }
                        }
                    }
                }
                batch.sort();
                log.extend(batch.into_iter().map(|line| format!("{step} {line}")));
            }
            (log, seen)
        }

        proptest! {
            #[test]
            fn skipping_a_pass_changes_nothing(
                policies in prop::collection::vec(0..POLICIES.len(), POINTS),
                script in events(),
            ) {
                let (full, _) = run(&policies, &script, false);
                let (skip, _) = run(&policies, &script, true);
                prop_assert_eq!(full, skip);
            }
        }

        /// The replays the proptest compares do happen: started again and again, ended by a live
        /// reading and by going idle, over policies that hold, debounce and beat.
        #[test]
        fn replays_are_compared() {
            let policies = [5, 6, 7, 2];
            let mut script = Vec::new();
            for round in 0..30usize {
                for i in 0..12usize {
                    let (point, value) = ((round + i) % POINTS, ((round * 7 + i) % 5) as i8 - 2);
                    script.push(Ev::Replay { point, value, src_ms: (100 + i * 300) as u16 });
                    script.push(Ev::Advance(40));
                }
                if round % 2 == 0 {
                    for point in 0..POINTS {
                        script.push(Ev::Offer { point, value: round as i8 % 3, bad: false }); // live: ends it
                    }
                }
                script.extend((0..10).map(|_| Ev::Advance(450))); // idle past REPLAY_IDLE
            }
            let (full, seen) = run(&policies, &script, false);
            let (skip, seen_skip) = run(&policies, &script, true);
            assert_eq!(full, skip);
            assert!(seen.replays >= 60 && seen.live_ends >= 40 && seen.idle_ends >= 40, "{seen:?}");
            assert!(full.len() > 300, "only {} lines compared", full.len());
            assert!(seen_skip.full_passes < seen.full_passes / 2, "{seen_skip:?} vs {seen:?}");
        }

        /// A reset makes an unreadable point readable again, so its heartbeat comes back: earlier
        /// than the bound the reporter had computed while the point was unreadable (there was
        /// none). The random script meets this only rarely.
        #[test]
        fn a_reset_rearms_the_heartbeat_of_an_unreadable_point() {
            let mut reporter = reporter_for(&[3, 3, 3, 3]); // a heartbeat every 2 s
            let subscribed: HashSet<(usize, String)> = (0..POINTS).map(|i| (0, format!("p{i}"))).collect();
            let secs = Duration::from_secs;
            let (_, reads) = reporter.due_at(secs(2), &subscribed, &HashSet::new());
            assert_eq!(reads.values().map(Vec::len).sum::<usize>(), POINTS, "every point is asked at 2 s");
            for i in 0..POINTS {
                reporter.no_data("srv", &format!("p{i}")); // none of them can be read on demand
            }
            let (_, reads) = reporter.due_at(secs(4), &subscribed, &HashSet::new());
            assert!(reads.is_empty(), "unreadable points are not asked again");
            assert_eq!(reporter.next, Duration::MAX, "nothing is due any more");
            reporter.reset_all_at(secs(10));
            let (_, reads) = reporter.due_at(secs(12), &subscribed, &HashSet::new());
            assert_eq!(reads.values().map(Vec::len).sum::<usize>(), POINTS, "readable again, asked at 12 s");
        }

        /// A device with a read in flight gets no heartbeat read (one read per device, §5.6), and
        /// the heartbeat is not lost: it is asked for on the first pass after the read returned.
        #[test]
        fn a_busy_device_keeps_its_heartbeat_for_later() {
            let mut reporter = reporter_for(&[3, 3, 3, 3]); // a heartbeat every 2 s
            let subscribed: HashSet<(usize, String)> = (0..POINTS).map(|i| (0, format!("p{i}"))).collect();
            let secs = Duration::from_secs;
            let busy: HashSet<usize> = [0].into();
            let (_, reads) = reporter.due_at(secs(2), &subscribed, &busy);
            assert!(reads.is_empty(), "device 0 is being read: no second read");
            assert!(reporter.next <= secs(2), "the heartbeat stays due: {:?}", reporter.next);
            let (_, reads) = reporter.due_at(secs(2) + Duration::from_millis(200), &subscribed, &HashSet::new());
            assert_eq!(
                reads.values().map(Vec::len).sum::<usize>(),
                POINTS,
                "once the read returned, every point is asked"
            );
        }

        /// A polled point's heartbeat is its next poll, so its readings leave the bound alone; a
        /// pushed point's heartbeat read is due max_interval after its reading.
        #[test]
        fn only_a_pushed_reading_pulls_the_bound_in() {
            let mut reporter = reporter_for(&[3, 3, 3, 3]); // a heartbeat every 2 s
            let p0 = reporter.points[&("srv".to_string(), "p0".to_string())].1.clone();
            let secs = Duration::from_secs;
            let polled: HashSet<(usize, String)> = HashSet::new();
            reporter.due_at(secs(1), &polled, &HashSet::new());
            assert_eq!(reporter.next, Duration::MAX, "nothing pushed, nothing to read on demand");
            reporter.offer_at(reading(&p0, 1, false, None), secs(1), &polled);
            assert_eq!(reporter.next, Duration::MAX, "a polled reading leaves the bound alone");
            let pushed: HashSet<(usize, String)> = [(0, "p0".to_string())].into();
            reporter.offer_at(reading(&p0, 2, false, None), secs(1), &pushed);
            assert_eq!(reporter.next, secs(3), "a pushed one's heartbeat read is due 2 s later");
        }

        /// The comparison must not be vacuous: with these policies the bound does let ticks go by.
        #[test]
        fn the_bound_skips_most_passes() {
            let script: Vec<Ev> = (0..200).map(|_| Ev::Advance(50)).collect();
            let (_, seen) = run(&[3, 3, 3, 3], &script, true); // a heartbeat only
            assert!(seen.full_passes < 20, "{} full passes in {} ticks", seen.full_passes, script.len());
        }
    }

    /// A replayed sample's intervals run on its source time, so a burst of history keeps the
    /// policy's rate; a replayed sample without a source time is reported as a live one.
    #[test]
    fn replayed_samples_run_the_policy_on_source_time() {
        let config: ConnectorConfig = toml::from_str(
            r#"
[connector]
protocol = "aveva-pi"
report = { min_interval = "10s" }

[[device]]
name = "pi"
protocol_address = {}

  [[device.point]]
  id = "temp"
  datatype = "float64"
  address = {}
"#,
        )
        .unwrap();
        let mut reporter = Reporter::new(&config);
        let start = OffsetDateTime::from_unix_timestamp(1_700_000_000).unwrap();
        let sample = |n: f64, source_ts: Option<OffsetDateTime>, replayed: bool| Sample {
            ts: start,
            device: "pi".into(),
            protocol: "aveva-pi",
            point: "temp".into(),
            mode: Mode::Typed,
            datatype: Some(DataType::Float64),
            value: Some(crate::model::Value::Number(n)),
            raw: Vec::new(),
            raw_group: 1,
            quality: Quality::Good,
            unit: None,
            addr: serde_json::json!({}),
            seq: None,
            error: None,
            source_value: None,
            source_ts,
            replayed,
        };
        // 30 seconds of one-per-second history, offered at once: one reading per 10 s of
        // source time comes out, not just the first.
        let mut published = 0;
        for i in 0..30 {
            let ts = start + time::Duration::seconds(i);
            published += reporter.offer(sample(i as f64, Some(ts), true), &HashSet::new()).len();
        }
        assert_eq!(published, 3);

        // Without a source time the sample is live: held behind the interval on the runtime clock.
        assert!(reporter.offer(sample(99.0, None, true), &HashSet::new()).is_empty());
        assert!(reporter.unstamped_replays.contains(&("pi".to_string(), "temp".to_string())));
    }

    #[test]
    fn capability_payload_carries_reports_without_repeating_defaults() {
        let caps = Capabilities {
            protocol: "modbus",
            version: "0",
            modes: vec![],
            datatypes: vec![],
            point_kinds: vec![],
            command_verbs: vec![],
            features: vec![],
            subscribe: false,
        };
        let config: ConnectorConfig = toml::from_str(
            r#"
[connector]
protocol = "modbus"
report = { max_interval = "15m" }

[[device]]
name = "plc-1"
protocol_address = {}
report = { on_change = true }

  [[device.point]]
  id = "temp"
  address = {}
  report = { deadband = 0.5 }

  [[device.point]]
  id = "level"
  address = {}

[[device]]
name = "plc-2"
protocol_address = {}

  [[device.point]]
  id = "flow"
  address = {}
"#,
        )
        .unwrap();
        let json: serde_json::Value = serde_json::from_str(&capability_payload(&caps, &config, None)).unwrap();
        assert_eq!(
            json["reports"],
            serde_json::json!({
                "default": { "max_interval": "15m" },
                "devices": [ { "device": "plc-1", "report": { "on_change": true } } ],
                "points": [ { "device": "plc-1", "point": "temp",
                              "report": { "max_interval": "15m", "on_change": true, "deadband": 0.5 } } ]
            })
        );

        let bare: ConnectorConfig = toml::from_str("[connector]\nprotocol = \"modbus\"\n").unwrap();
        let json: serde_json::Value = serde_json::from_str(&capability_payload(&caps, &bare, None)).unwrap();
        assert!(json.get("reports").is_none());

        // An empty table declares nothing (the C build agrees).
        let empty: ConnectorConfig = toml::from_str(
            "[connector]\nprotocol = \"modbus\"\nreport = {}\n[[device]]\nname = \"d\"\nprotocol_address = {}\nreport = {}\n",
        )
        .unwrap();
        let json: serde_json::Value = serde_json::from_str(&capability_payload(&caps, &empty, None)).unwrap();
        assert!(json.get("reports").is_none());
    }

    /// Every `call_method` point is listed, labelled or not, with its address as configured; a
    /// configuration without methods adds no `methods` (§7).
    #[test]
    fn capability_payload_lists_methods() {
        let caps = Capabilities {
            protocol: "opcua",
            version: "0",
            modes: vec![],
            datatypes: vec![],
            point_kinds: vec![],
            command_verbs: vec![CALL_METHOD_VERB.into()],
            features: vec![],
            subscribe: false,
        };
        let config: ConnectorConfig = toml::from_str(
            r#"
[connector]
protocol = "opcua"

[[device]]
name = "Pump01"
protocol_address = {}
  [[device.point]]
  id = "flow"
  datatype = "float64"
  name = "Flow"
  address = { node_id = "ns=2;i=9" }
  [[device.point]]
  id = "startPump"
  access = "call_method"
  address = { object_id = "ns=2;i=6", method_id = "ns=2;i=25" }
  [[device.point]]
  id = "setOperatingLevel"
  access = "call_method"
  name = "Set operating level"
  description = "Target level in %"
  address = { object_id = "ns=2;i=6", method_id = "ns=2;i=27", inputs = ["int64"] }
"#,
        )
        .unwrap();
        let payload: serde_json::Value =
            serde_json::from_str(&capability_payload(&caps, &config, None)).unwrap();
        assert_eq!(
            payload["methods"],
            serde_json::json!([
                { "device": "Pump01", "point": "startPump",
                  "address": { "object_id": "ns=2;i=6", "method_id": "ns=2;i=25" } },
                { "device": "Pump01", "point": "setOperatingLevel",
                  "name": "Set operating level", "description": "Target level in %",
                  "address": { "object_id": "ns=2;i=6", "method_id": "ns=2;i=27", "inputs": ["int64"] } }
            ])
        );
        let plain: ConnectorConfig = toml::from_str(BASE).unwrap();
        let payload: serde_json::Value =
            serde_json::from_str(&capability_payload(&caps, &plain, None)).unwrap();
        assert!(payload.get("methods").is_none());
    }

    #[test]
    fn capability_payload_carries_parameter_keys() {
        let caps = Capabilities {
            protocol: "modbus",
            version: "0",
            modes: vec![],
            datatypes: vec![],
            point_kinds: vec![],
            command_verbs: vec![],
            features: vec![],
            subscribe: false,
        };
        let keyed: ConnectorConfig = toml::from_str(
            r#"
[connector]
protocol = "modbus"

[[device]]
name = "plc1"
protocol_address = { transport = "tcp", host = "127.0.0.1", port = 502, unit_id = 1 }
  [[device.point]]
  id = "firmwareVersion"
  datatype = "uint16"
  address = { table = "holding", address = 1, count = 1 }
  meta = { parameter = { key = "firmware.version" } }
"#,
        )
        .unwrap();
        let payload: serde_json::Value =
            serde_json::from_str(&capability_payload(&caps, &keyed, None)).unwrap();
        assert_eq!(
            payload["parameter_keys"],
            serde_json::json!([
                { "device": "plc1", "point": "firmwareVersion", "key": "firmware.version" }
            ])
        );
        let plain: ConnectorConfig = toml::from_str(BASE).unwrap();
        let payload: serde_json::Value =
            serde_json::from_str(&capability_payload(&caps, &plain, None)).unwrap();
        assert!(payload.get("parameter_keys").is_none());
    }

    #[test]
    fn management_caps_are_advertised() {
        let mut caps = Capabilities {
            protocol: "modbus",
            version: "0.0.0",
            modes: vec![],
            datatypes: vec![],
            point_kinds: vec![],
            command_verbs: vec!["write".into()],
            features: vec!["polling".into()],
            subscribe: false,
        };
        augment_management_caps(&mut caps);
        for verb in ["write", "set-config", "define-device", "remove-device"] {
            assert!(caps.command_verbs.iter().any(|v| v == verb), "missing {verb}");
        }
        assert!(caps.features.iter().any(|f| f == "management"));
    }

    /// A module stand-in that records the write requests it is handed and echoes them back,
    /// as the real modules do.
    #[derive(Default)]
    struct Recorder(Vec<CommandRequest>);

    #[async_trait::async_trait]
    impl Connector for Recorder {
        fn configure(&mut self, _: &ConnectorConfig) -> Result<(), crate::connector::ConfigError> {
            Ok(())
        }
        fn capabilities(&self) -> Capabilities {
            Capabilities {
                protocol: "test",
                version: "0",
                modes: vec![Mode::Typed],
                datatypes: vec![],
                point_kinds: vec![],
                command_verbs: vec!["write".into()],
                features: vec![],
                subscribe: false,
            }
        }
        async fn connect(&mut self) -> Result<Vec<LinkReport>, ConnectorError> {
            Ok(vec![])
        }
        async fn read_points(
            &mut self,
            _: &crate::model::DeviceId,
            _: &[PointRef],
        ) -> Result<Vec<Sample>, ConnectorError> {
            Ok(vec![])
        }
        async fn execute(
            &mut self,
            _: &crate::model::DeviceId,
            _: &str,
            request: &CommandRequest,
        ) -> Result<CommandResult, ConnectorError> {
            self.0.push(request.clone());
            Ok(CommandResult {
                point: request.point.clone(),
                value: request.value.clone(),
                raw: request.raw.clone(),
            })
        }
        async fn disconnect(&mut self) -> Result<(), ConnectorError> {
            Ok(())
        }
    }

    /// A module that can call methods, or not: only its verbs differ.
    struct Methods(bool);

    #[async_trait::async_trait]
    impl Connector for Methods {
        fn configure(&mut self, _: &ConnectorConfig) -> Result<(), crate::connector::ConfigError> {
            Ok(())
        }
        fn capabilities(&self) -> Capabilities {
            let mut verbs = vec!["write".to_string()];
            if self.0 {
                verbs.push(CALL_METHOD_VERB.to_string());
            }
            Capabilities {
                protocol: "test",
                version: "0",
                modes: vec![Mode::Typed],
                datatypes: vec![],
                point_kinds: vec![],
                command_verbs: verbs,
                features: vec![],
                subscribe: false,
            }
        }
        async fn connect(&mut self) -> Result<Vec<LinkReport>, ConnectorError> {
            Ok(vec![])
        }
        async fn read_points(
            &mut self,
            _: &crate::model::DeviceId,
            _: &[PointRef],
        ) -> Result<Vec<Sample>, ConnectorError> {
            Ok(vec![])
        }
        async fn disconnect(&mut self) -> Result<(), ConnectorError> {
            Ok(())
        }
    }

    const METHODS: &str = r#"
[connector]
protocol = "test"

[[device]]
name = "plc-1"
protocol_address = {}
  [[device.point]]
  id = "setpoint"
  datatype = "int32"
  access = "read_write"
  address = {}
  [[device.point]]
  id = "multiply"
  access = "call_method"
  address = {}
"#;

    /// A `call_method` point is refused unless the connector lists `call-method` (§3.3); a
    /// configuration without one is configured as before by any connector.
    #[test]
    fn call_method_points_need_a_connector_that_calls_methods() {
        let config: ConnectorConfig = toml::from_str(METHODS).unwrap();
        assert!(configure(&mut Methods(true), &config).is_ok());
        assert_eq!(
            configure(&mut Methods(false), &config).unwrap_err().to_string(),
            "invalid configuration: device 'plc-1': point 'multiply': the test connector cannot call methods"
        );
        let plain: ConnectorConfig = toml::from_str(&METHODS.replace("call_method", "write")).unwrap();
        assert!(configure(&mut Methods(false), &plain).is_ok());
    }

    /// What the runtime checks before a `call-method` reaches the module, and the request the
    /// module then receives: the arguments, default none, as an array in `value`.
    #[test]
    fn call_method_requests_are_checked_before_the_module() {
        let config: ConnectorConfig = toml::from_str(METHODS).unwrap();
        let request = |point: &str, json: serde_json::Value| {
            call_method_request(&config, "plc-1", point, &json)
        };

        let ok = request("multiply", serde_json::json!({ "arguments": [6, "7"] })).unwrap();
        assert_eq!(ok.point, "multiply");
        assert_eq!(ok.value, Some(serde_json::json!([6, "7"])));
        assert_eq!(request("multiply", serde_json::json!({})).unwrap().value, Some(serde_json::json!([])));

        assert_eq!(
            request("multiply", serde_json::json!({ "arguments": 5 })).unwrap_err(),
            "arguments must be an array"
        );
        assert_eq!(
            request("setpoint", serde_json::json!({ "arguments": [] })).unwrap_err(),
            "point setpoint is not a method"
        );
        assert_eq!(
            request("nope", serde_json::json!({})).unwrap_err(),
            "unknown point nope on device plc-1"
        );
    }

    const SCALED: &str = r#"
[connector]
protocol = "test"

[[device]]
name = "plc-1"
protocol_address = {}
  [[device.point]]
  id = "setpoint"
  datatype = "uint16"
  access = "read_write"
  address = {}
  transform = { multiplier = 0.1 }
  [[device.point]]
  id = "broken"
  datatype = "uint16"
  access = "read_write"
  address = {}
  transform = { multiplier = 0 }
  [[device.point]]
  id = "readonly"
  datatype = "uint16"
  address = {}
  transform = { multiplier = 0 }
"#;

    fn write(point: &str, value: serde_json::Value) -> CommandRequest {
        CommandRequest {
            point: point.into(),
            value: Some(value),
            value_repr: None,
            raw: None,
        }
    }

    /// The runtime hands the module the raw value for an engineering-unit write, and the
    /// result echoes the value as requested.
    #[tokio::test]
    async fn execute_write_hands_the_connector_raw_units() {
        let config: ConnectorConfig = toml::from_str(SCALED).unwrap();
        let mut rec = Recorder::default();
        let request = write("setpoint", serde_json::json!(21.5));
        let result = execute_write(&mut rec, &config, "plc-1", "write", &request)
            .await
            .unwrap();
        assert_eq!(rec.0[0].value, Some(serde_json::json!(215)));
        assert_eq!(result.value, Some(serde_json::json!(21.5)));
    }

    /// A transform with no inverse fails the write before the module is called.
    #[tokio::test]
    async fn execute_write_refuses_a_non_invertible_transform() {
        let config: ConnectorConfig = toml::from_str(SCALED).unwrap();
        let mut rec = Recorder::default();
        let err = execute_write(
            &mut rec,
            &config,
            "plc-1",
            "write",
            &write("broken", serde_json::json!(1)),
        )
        .await
        .unwrap_err();
        assert_eq!(
            err.to_string(),
            "point broken transform is not invertible (multiplier 0)"
        );
        assert!(rec.0.is_empty());
    }

    /// Points and devices the configuration does not define, and read-only points, reach the
    /// module unchanged.
    #[tokio::test]
    async fn execute_write_passes_unknown_points_through() {
        let config: ConnectorConfig = toml::from_str(SCALED).unwrap();
        let mut rec = Recorder::default();
        let request = write("nope", serde_json::json!(21.5));
        execute_write(&mut rec, &config, "plc-1", "write", &request)
            .await
            .unwrap();
        execute_write(
            &mut rec,
            &config,
            "plc-9",
            "write",
            &write("setpoint", serde_json::json!(21.5)),
        )
        .await
        .unwrap();
        // read-only: the module's access check answers, not the transform
        execute_write(
            &mut rec,
            &config,
            "plc-1",
            "write",
            &write("readonly", serde_json::json!(1)),
        )
        .await
        .unwrap();
        assert_eq!(rec.0[0].value, Some(serde_json::json!(21.5)));
        assert_eq!(rec.0[1].value, Some(serde_json::json!(21.5)));
        assert_eq!(rec.0[2].value, Some(serde_json::json!(1)));
    }
}
