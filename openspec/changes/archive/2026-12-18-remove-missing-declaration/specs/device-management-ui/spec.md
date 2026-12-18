## MODIFIED Requirements

### Requirement: Registering a file on a gateway
To register a connector file `<name>` on a gateway, the UI SHALL request a fresh snapshot of
`tedge-configuration-plugin`, append one `[[files]]` entry with the path
`/etc/tedge/plugins/ot/<name>.toml`, the type `tedge-dot-<name>`, user and group `tedge` and mode
`0o644`, and send the result back. A point library `<protocol>.<name>` SHALL get the path
`/etc/tedge/plugins/ot/points.d/<protocol>/<name>.toml`, the type
`tedge-dot-points.<protocol>.<name>`, and additionally `parent_user` and `parent_group` `tedge` and
`parent_mode` `0o755`. Files registered in one send SHALL be appended in one edit. It SHALL keep the rest of the file unchanged, byte for byte. It
SHALL show the entry for confirmation before sending. It SHALL refuse when the path is already
registered under another type. Right before sending, it SHALL refuse, sending nothing, when a newer
snapshot of `tedge-configuration-plugin` was taken since the one it read, such as for another
browser's or user's edit, which one of the two sends would otherwise overwrite. The UI SHALL delete the temporary binary when the send of the list
succeeded or failed, and SHALL keep it while that send is pending, so that a gateway that picks it
up later still finds it.

#### Scenario: Adding a connector file
- **WHEN** a user adds the entry `tedge-dot-line-3` to a gateway that does not offer that type
- **THEN** the gateway's list gains one entry for `/etc/tedge/plugins/ot/line-3.toml`, the gateway offers `tedge-dot-line-3`, and a `c8y_DownloadConfigFile` operation installs the file

#### Scenario: Path registered under another type
- **WHEN** the gateway's list already has `/etc/tedge/plugins/ot/line-3.toml` with the type `line3`
- **THEN** the UI refuses to register it, names the existing type, and sends nothing

#### Scenario: File already on the gateway
- **WHEN** a user registers `modbus` on a gateway with the packaged `modbus.toml`
- **THEN** the gateway offers `tedge-dot-modbus`, and its snapshot holds the packaged file

#### Scenario: Gateway not picking up the list
- **WHEN** the gateway doesn't pick up the send of the list while the UI waits
- **THEN** the temporary binary stays, and the gateway can still download it when it connects

#### Scenario: List read again before the send
- **WHEN** another browser requests a snapshot of `tedge-configuration-plugin` while the confirmation of `tedge-dot-line-3` is open, and the user confirms
- **THEN** the UI sends nothing, and says to try again

### Requirement: OT connectors device tab
Devices whose `c8y_SupportedConfigurations` contains `tedge-configuration-plugin` SHALL get an "OT
connectors" tab. Other devices SHALL not get it. The tab SHALL list the files the gateway manages,
its `tedge-dot-` types: connector files, then point libraries, each with its file name, protocol
and status. It SHALL open the selected file in an editor pane beside the list, the way Device
Management's Configuration tab shows a device's file, without a repository half. The tab SHALL
offer Add file and Reload, and SHALL keep the namespaces card below the list and the pane. It SHALL
work on this gateway only: sending a file to several gateways stays on the OT connectors page, and
the tab SHALL offer no action that deletes a file on the gateway. Remove declaration, for a file that
is Not on gateway, SHALL take out only its entry in `tedge-configuration-plugin.toml`.

#### Scenario: Device without thin-edge.io
- **WHEN** a device's supported configurations do not contain `tedge-configuration-plugin`
- **THEN** the device has no "OT connectors" tab

#### Scenario: Gateway without connector files
- **WHEN** a thin-edge.io gateway supports no `tedge-dot-` type
- **THEN** the tab shows an empty list with Add file

#### Scenario: Files and pane
- **WHEN** a gateway supports `tedge-dot-opcua-pump` and `tedge-dot-points.modbus.energy-meter`, and a user selects `opcua-pump.toml`
- **THEN** the list shows `opcua-pump.toml` under Connector files and `energy-meter.toml` under Point libraries, and the pane shows `opcua-pump.toml` with the path `/etc/tedge/plugins/ot/opcua-pump.toml`

### Requirement: Registered file missing on the gateway
When the newest `c8y_UploadConfigFile` or `c8y_DownloadConfigFile` operation of a file's type is a
failed snapshot request whose failure reason contains "Config file not found", the tab SHALL show
the file as Not on gateway. When the file is selected, the pane SHALL say that the file is declared
but that there is no file at its path, show the path and offer Create file as its main action, with
Add file's starts, except *File already on the gateway*, to give it content, and for a connector
file with the choice of the protocol, which its name doesn't tell; Install SHALL then create the
file. Beside Create file, the pane SHALL offer Remove declaration, as "Removing a declaration"
describes; when it is done, the file SHALL leave the list. The pane SHALL offer both while the file
has no change, also when it has content of the file from an earlier send or snapshot, which it SHALL
then show below them; a change to that content SHALL be installed like any other, also when it is
the same as that content, which isn't on the gateway: Changes SHALL show it as a new file, and the
change SHALL stay until a send or a read that succeeded says the gateway has its content, also while
the file is being read. A change of a file whose type the gateway no longer supports, such as one
made while the declaration was being removed, SHALL stay, as a new file that Install declares again,
also when the removal's wait for the gateway failed. Neither SHALL be available while the
declaration is being removed, and Remove declaration SHALL not be while a file is being installed or
another declaration removed. When Discard drops the change of a declared file of which the tab has
no content from the gateway, such as after a first Install that declared the file and then failed,
the pane SHALL read the file from the gateway, so that a file that isn't there shows as Not on
gateway.

#### Scenario: Snapshot of a missing file
- **WHEN** the snapshot request for `tedge-dot-opcua2` failed with `Config file not found: /etc/tedge/plugins/ot/opcua2.toml`
- **THEN** the list shows `opcua2.toml` as Not on gateway, and the pane shows `/etc/tedge/plugins/ot/opcua2.toml`, Create file with the starts of Add file, and Remove declaration

#### Scenario: File sent afterwards
- **WHEN** a file of type `tedge-dot-opcua2` was sent successfully after that failed request
- **THEN** the list shows it as Written

#### Scenario: Declaration removed
- **WHEN** a user chooses Remove declaration for `opcua2.toml`, which is Not on gateway, and confirms
- **THEN** the gateway no longer supports `tedge-dot-opcua2`, `opcua2.toml` leaves the list, and no file on the gateway is deleted

#### Scenario: File removed from the gateway after a send
- **WHEN** `opcua2.toml` was written, its file was then removed on the gateway, and a read reports it missing
- **THEN** the pane shows Not on gateway with Create file and Remove declaration, and the content last written below them

#### Scenario: Same content as last written
- **WHEN** `opcua2.toml` is Not on gateway with the content last written below, and a user creates it from a start that gives the same content
- **THEN** the pane shows 1 change, Changes shows a new file, and Install is enabled

#### Scenario: Read with the same content as last written
- **WHEN** a user chooses Sync from gateway for that file, and the read reports it missing again
- **THEN** the change stays while the read runs and after it

#### Scenario: Change during a removal
- **WHEN** a user changes `opcua2.toml`'s content while its declaration is being removed
- **THEN** after the removal `opcua2.toml` stays in the list as New, with the change

#### Scenario: Discard after a failed first install
- **WHEN** Install declared the new file `line4.toml`, its send failed, and a user chooses Discard
- **THEN** the pane reads `line4.toml` from the gateway, and shows it as Not on gateway with Remove declaration

### Requirement: Adding a file on the tab
Add file SHALL ask for the kind, connector file or point library, the name, the protocol, and where
to start: *<Protocol> example*, *Repository entry* (entries of that kind, for the gateway's device
type or none, listed and searched as in Replace with repository entry), *Upload a file*, *Copy from
another gateway*, or *File already on the gateway*. It SHALL show the path the name gives, and an
example of a name that fits the kind and the start: a file the gateway can have already, such as
`modbus`, for *File already on the gateway*, and for a new file a name of the user's own, such as
`line2-press` for a connector file and `hydraulic-press`, a device type, for a point library. An
uploaded file SHALL give its name while the user hasn't typed one, and the name SHALL go with the
upload. Add file SHALL refuse a name that is not valid, and SHALL refuse a name the gateway already
manages, naming that file. Create SHALL add the file to the list and open it in the pane as an
unsent change, with nothing changed on the gateway until Install, and SHALL say that Install
declares the file first. *Copy from another gateway* SHALL offer the files of that kind that another
thin-edge.io gateway has a snapshot of, and SHALL request nothing from that gateway. Create SHALL be
disabled while there is no such file, or while the files of the gateway picked are still loading.
*File already on the gateway* SHALL say Declares the file. Its content stays as it is. It SHALL
declare the file, after the confirmation "Registering a file on a gateway" describes, and request a
snapshot of it, sending nothing else; the tab SHALL follow that request and show its result without
a reload. A new connector file's service name SHALL follow its name, as "Service name of a new
connector file" describes, also when it starts as `tedge-dot-<file name>` of the file it was copied
from.

#### Scenario: New file from the example
- **WHEN** a user adds the connector file `line2-press` with the protocol Modbus, starting from the Modbus example
- **THEN** the list shows `line2-press.toml` with 1 change, the pane holds the example with the service name `tedge-dot-line2-press`, and the gateway gets no operation

#### Scenario: File already on the gateway
- **WHEN** a user adds `modbus` as a *File already on the gateway* on a gateway that has the packaged `modbus.toml` but doesn't manage it
- **THEN** after the confirmation the gateway supports `tedge-dot-modbus`, and the pane shows the packaged file as read from the gateway

#### Scenario: Copy from another gateway
- **WHEN** a user adds `opcua-pump` as a copy of `line1-gateway`'s `opcua-pump.toml`, whose newest snapshot is from 3 Dec
- **THEN** the pane holds that snapshot's content, and `line1-gateway` gets no operation

#### Scenario: Name already managed
- **WHEN** a user enters the name `opcua-pump` on a gateway that supports `tedge-dot-opcua-pump`
- **THEN** Add file refuses it and names `opcua-pump.toml`

#### Scenario: File the gateway doesn't have
- **WHEN** a user adds `line3` as a *File already on the gateway*, and the gateway has no `line3.toml`
- **THEN** the list shows `line3.toml` as Not on gateway, and its pane offers Create file and Remove declaration

## ADDED Requirements

### Requirement: Removing a declaration
To remove the declaration of a file, the UI SHALL request a fresh snapshot of
`tedge-configuration-plugin`, take out the one `[[files]]` entry of the file's type, and send the
result back, as "Registering a file on a gateway" sends it. It SHALL take out the entry's lines,
this plugin's comment directly above it, and one blank line beside it, and SHALL keep the rest of
the file unchanged, byte for byte. It SHALL show the entry for confirmation before sending, and say
that no file is deleted. It SHALL refuse, sending nothing, when the type is declared for another
path or more than once, and when the entry cannot be taken out without changing the rest of the
list, such as for a list written as an inline array. After the send it SHALL wait until the gateway
no longer supports the type. A type the gateway no longer supports SHALL count as removed. It SHALL
take an entry's type as thin-edge.io does: its `type`, else, only when it has none, its path. Right
before sending, it SHALL refuse as "Registering a file on a gateway" does when the list was read
again. When the wait ends without the gateway dropping the type, it SHALL say that the list no
longer declares the type; when the list has no entry of a type the gateway still supports, such as
then, Remove declaration SHALL wait for the gateway again without sending anything. A refusal or a
failure SHALL show its reason. In one
browser tab, the declarations and removals of a gateway SHALL run one at a time, on the tab, its
dialogs and the OT connectors page alike: one that starts while another runs SHALL wait until that
one has ended, and say so where it shows its steps.

#### Scenario: Entry added by the plugin
- **WHEN** a user removes the declaration of `tedge-dot-line3`, which Add file appended with its comment
- **THEN** the gateway's list is the one before that declaration, and the gateway no longer supports `tedge-dot-line3`

#### Scenario: Type declared for another path
- **WHEN** the gateway's list declares `tedge-dot-line3` for `/opt/line3.toml`
- **THEN** the UI refuses to remove it, names that path, and sends nothing

#### Scenario: Declaration during a removal
- **WHEN** a user declares `modbus` with Add file while the removal of `opcua2.toml`'s declaration still waits for the gateway
- **THEN** the declaration starts once the removal has ended, and the gateway's list has the entry of `modbus` and not the one of `opcua2.toml`

#### Scenario: Gateway slow to drop the type
- **WHEN** the gateway still supports `tedge-dot-line3` when the wait after the send ends, and a user chooses Remove declaration again later
- **THEN** the first attempt says that the list no longer declares `tedge-dot-line3`, and the second waits for the gateway without a confirmation or a send

#### Scenario: Cancelled
- **WHEN** a user cancels the confirmation
- **THEN** the gateway gets no `c8y_DownloadConfigFile` operation, and the file stays Not on gateway
