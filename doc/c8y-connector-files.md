# Managing connector files from Cumulocity

The Device Management plugin in [ui/](../ui/) keeps tedge-dot connector files and point
libraries in Cumulocity's configuration repository, checks and edits them in one place, and
installs them on thin-edge.io gateways through configuration management. Nothing has to be
installed or changed on the gateways.

## Requirements

- Cumulocity with Device Management 1025.
- Gateways with thin-edge.io 2.x and tedge-dot 0.0.13 or later. Earlier tedge-dot releases do not
  apply a changed file on their own; they need a reload after each update, for example the
  `config_update` workflow step the OPC-UA solution blueprint uses.
- These roles, which are the ones the platform asks for:
  - Adding an entry, also with *Save to repository* on the OT connectors tab: inventory admin or
    inventory create, or managed-object admin or create together with binary admin or create.
    Without them, the OT connectors page hides *Add*, *Upload* and *Duplicate*, and the tab hides
    *Save to repository*, as Device Management hides *Save to repository* on a snapshot.
  - Changing or deleting an entry: inventory admin or managed-object admin, or owning the entry.
  - Sending to a gateway, and installing or reading a file on the OT connectors tab: device control
    admin, or admin rights on the device through an inventory role. Adding a file the gateway does
    not have yet, and installing a changed file, also upload a file: inventory admin or create, or
    binary admin or create. The tab deletes a file's earlier uploads where you may delete them:
    inventory admin or managed-object admin, or owning the upload.
  - Sending to a group: bulk operation admin.

  The other actions stay visible, as in Device Management; the platform refuses what a user may
  not do, and the plugin shows its message.

## Installing the plugin

1. Download `tedge-dot-ui_<version>.zip` from the
   [release](https://github.com/thin-edge/tedge-dot/releases).
2. In Administration > Ecosystem > Extensions, add the zip.
3. Add the plugin to the Device Management application you use. Plugins go into a custom
   application: if your tenant runs the built-in Device Management, create a copy of it first.

To update the plugin, add the new zip as a new version in step 2. The application keeps the
version it has until you upgrade the plugin: in Administration > Ecosystem > Applications, open
the application, go to Plugins, and upgrade OT connectors.

## How files are named

A connector file `/etc/tedge/plugins/ot/<name>.toml` is the configuration type
`tedge-dot-<name>`. Names use letters, digits, `.`, `_` and `-`, and start with a letter or a
digit. The OPC-UA solution blueprint declares `opcua-pump.toml` as `tedge-dot-opcua-pump`, so its
gateways show up as they are.

A point library `/etc/tedge/plugins/ot/points.d/<protocol>/<name>.toml` is the type
`tedge-dot-points.<protocol>.<name>`, for example `tedge-dot-points.modbus.acme-meter`. Connector
file names may not start with `points.`, so the two kinds never share a type.

## OT connectors in the Management menu

The page lists the configuration repository entries whose type starts with `tedge-dot-`: connector
files first, point libraries in a second list (see [Point libraries](#point-libraries)).

- **Add connector file** opens the editor with a starting point for a protocol. Give the entry a
  name, the file name it gets on gateways, and optionally a device type. The service name
  follows the file name, `tedge-dot-<file name>`, until you set another one: the starting points
  use `tedge-dot-<protocol>`, the name of the packaged example file, and two connectors with one
  service name keep knocking each other off the broker. The editor warns about any connector file
  that uses a packaged example's service name, and offers `tedge-dot-<file name>`.
- **Upload connector file** adds an existing `.toml` file. The file is checked like the editor
  checks a file and becomes an entry named after it: `line-3.toml` is the type `tedge-dot-line-3`.
  A file with a `[library]` table becomes a point library of its protocol instead. A valid file is
  added with *Add file*, optionally for one device type. A file with problems can be opened in the
  editor to fix it there. Other TOML files are refused.
- **Edit** opens the file in the editor. Saving replaces the entry's file.
- **Duplicate** opens a copy in the editor, not saved yet: the same content, description and
  device type, named "<name> copy" with the file name `<file>-copy`. The copy of a connector file
  gets the service name `tedge-dot-<file>-copy`, because a service name must be unique on a
  gateway; everything else, comments included, stays as it is.
- **Send to a gateway** installs the file on one gateway, declaring it first when the gateway
  does not manage it (see [Declaring a file on a gateway](#declaring-a-file-on-a-gateway)).
- **Send to a group** creates one bulk operation for the devices in a group. A group send never
  declares files: the dialog lists the devices in the group that do not support the file's
  type, because their operations would fail. It checks the devices directly in the group, not
  those in subgroups.
- **Delete** removes the entry and its file from the repository. Gateways keep their copy.

### Form and TOML

The editor shows a file as a **form** or as **TOML**, switched above the editing area. Both edit
the same file. The form shows a connector file points first: its devices, and the points of the
selected device in a table. A point, and the settings of a device or the whole file, open in bottom
drawers. On a narrow screen, such as a phone, a device list becomes a select.

#### Devices

Up to five devices show as tabs, each with its number of points. From six devices on, a list on
the left replaces the tabs: filter it by name or address. Each entry shows where the device
connects and, on a gateway's tab, its state: the time of its newest data, *No data since* and a
time when Cumulocity marks it unavailable, or *No device yet* when the gateway hasn't registered
it. A new device shows its values some seconds after its install. **Add device** is the last tab or
entry.

Under the tabs, the device's line says where it connects, such as its OPC UA endpoint or its Modbus
host and port, with its security and sign-in for OPC UA and the device type in force. **Edit**
opens Device settings. **Connector settings**, above the devices, opens the file's settings.

#### The points table

The table lists the device's points: its own points and the points it inherits from its point
libraries, marked with the library. Its columns are:

- **Point**: the id, with the address, data type and unit below it. The tooltip shows a long address
  in full.
- **In Cumulocity**: what the point becomes: a measurement with its fragment and series, an alarm
  with its type and Cumulocity's icon for its severity, an event, a parameter or a method. The
  tooltip shows a long name in full and names the severity.
- **Last value**, on a gateway's tab: see [Last values](#last-values). A table too narrow for it
  leaves it out; the point's drawer shows it, too.

The filters above the table count the points of each kind: Measurements, Alarms, Events,
Parameters, Methods, and *Not sent* for points that become nothing. The table's title says what it
shows, such as *All points · 24 in Pump01*, or *2 of 24* under a search. Search finds points by
id, name and address.

Select a row, or its **Edit**, to open the point. **Delete** asks first and removes the point.
Select points with their checkboxes for the same on several at once: the bar above them has
**Export**, which saves them as a list (see [Point lists](#point-lists)), **Delete**, and
**Cancel**. Inherited points can be exported but not deleted: Delete leaves them in place and says
so. Another device keeps the search and the filter and ends the selection; another file starts
without all three. **Discard** and any other content you load into the editor end the selection,
too.

**Add points** offers **Add point**, which opens a new point with example settings, and the sources
[Add device](#add-device) has:

- **Browse server** (OPC UA) opens a drawer with the nodes of a namespace file of the device's
  server, and the points the ticked nodes give (see [Browse server](#browse-server)).
- **Library** adds a point library to the device's libraries, after a look at its points. A point
  the device has itself, or gets from a library before it, is marked: the device's own counts, and
  of two libraries the later one. A library's own form doesn't offer it.
- **Paste a list** (Modbus, OPC UA and SNMP) adds the rows of a spreadsheet (see
  [Point lists](#point-lists)). A row whose id the device already has is left out.

Each is one edit, and the table goes to the first point added. Nothing is sent before Install.

With the keyboard, tab to the points: the up and down arrows move from row to row, Enter opens the
point, and Tab goes on to the row's checkbox, Edit and Delete. Enter on **Add points** opens its menu
on the first entry; the up and down arrows move in it, and Escape closes it.

#### A point's drawer

The drawer's header shows the point's id, its device and address, and arrows to the previous and
next point, in the table's order. On a gateway's tab, the point's last value stands below its
cards. The sections:

- **On the device**: the id, the address fields of the protocol, the data type, the unit and the
  access. For OPC UA, **Browse** next to the node ID picks a node in a namespace file of the
  device's server, in place of the sections: the newest file of the device's endpoint first, others
  on request. On a gateway's tab, a point library opens the file of the first device there that uses
  the library and has one. A click on a folder opens or closes it. A structure opens, too, and lists
  its fields to pick from. *Current* marks the node or field the point has now. Browse offers only
  what fits the point's access: methods for `call_method`, variables and fields for any other. The
  rest is grayed out, and its tooltip says why; to turn a point into a method, set **Access** first.
  That takes out what a method can't have: the node ID, the data type, the unit, the interval and
  the cards' settings; setting it back before **Apply** brings them back. **Use node** sets the
  point's address and data type, and shows the type the server reports next to the data type. It
  sets the unit when the point has none or still has the former node's; a unit of your own stays.
  **Back** changes nothing. The tree, the choice of a file, Upload and the scan work as in
  [Browse server](#browse-server), and Enter picks the current node.
- **In Cumulocity**: one card for each thing the point can become, with a switch. Each card writes
  the point's `meta` as the flows read it ([flows/README.md](../flows/README.md)), changing only
  the keys it sets. A card that is on without an entry in the file says why: *On by default*, or
  *On because access is read_write*:
  - *Measurement*: off writes `meta.measurement = false`; type, fragment and series write
    `meta.measurement = { type, fragment, series }`. Text points can't be measurements.
  - *Alarm*: `meta.alarm`, one table for one alarm and a list for more. *When* offers what the value
    can meet: while a boolean is true (no `when`), a number above or below a limit with a
    hysteresis, or any value equal or not equal to others. A new alarm starts without a limit or
    value, and *Value needed* keeps Install and Save disabled until you enter one. A condition that
    can never hold, such as while true for a number, shows *Never raised* with the reason. An alarm
    or event the flows skip, for example for a severity they don't know, shows why. You can still
    install the file; the checks and the install dialog name both. A delay (`after`, `repeat_after`
    or `repeat_max`, in the TOML view) that is no duration keeps the file from being installed.
    Points and devices with `enabled = false` aren't checked for any of this.
    Choosing another condition and going back gives the former one back, as long as you didn't edit
    it in between. Severity, text and type are optional; empty ones use the flows' defaults.
  - *Event*: `meta.event`, raised on every change of the value, when it becomes true, or when it is
    above, below, equal or not equal, as for an alarm; *Every sample* writes `every = true`. Without
    it, an event is raised when its condition starts to hold, so a condition that always holds shows
    *Never raised*. A condition of the file with two limits shows the second below the first, such
    as *Also below 10*, and keeps it.
  - *Parameter*: `meta.parameter`, a setting Cumulocity shows and can change, with its set, group,
    key and fragment. Separate several sets or groups with commas. The card shows where the value
    is published, such as `opcua_control_parameters.plc_running` (the set, then the key). The set's
    name is made from the device type and the group unless **Set** names it, and a **Fragment**
    publishes the value on its own, without set or key. A field that another one leaves out says so.
  - A method point (`access = "call_method"`) has only the *Method* card: Cumulocity calls it
    with a `c8y_CallMethod` operation.
- **Data reporting**, for points with a value: *Read by* (Subscription or Cyclic read for OPC UA,
  the poll interval for the other protocols) with its interval, and *Transmit*: Every reading, On
  change (with a deadband and a debounce), or, in grouped output, Every interval with the aggregates
  mean, min, max and last. Every reading and On change also have *At most every* and a heartbeat.
  Every interval without aggregates shows *At most every* while one is set or inherited, as it holds
  back those values, too. Aggregates need every reading: choosing them switches both off, and when
  the device or the connector sets one later, the drawer says so and offers *Switch off*. The
  deadband is a number in the point's unit, or a percentage such as `2%`. Every interval starts with
  `1m` unless the device or the connector sets a duration. The drawer estimates how many values a
  day that sends. Changing *Read by* takes the interval of the former choice out of the point. An
  interval is a number with `ms`, `s`, `m` or `h`, such as `10s`; the form drops a space between
  them.
- **Advanced**: the name, the description, *Enabled*, *Publish samples*, which an alarm, an event
  and a parameter need, scaling (multiplier and offset), the Modbus byte and word order, and the
  keys the form has no field for, listed as "Also set, kept as is".

The arrows keep what you changed: going to another point writes the shown point's changes into the
file, as **Apply** does. **Cancel** drops only the changes of the point shown.

An inherited point is read-only, and the drawer says which library it comes from. **Override** adds
a point with the same id to the device, which patches the library's point: the fields you then set
are the device's own, the others stay the library's and show its values as placeholders. Only the
differences are written, so later changes to the library still arrive. Switching a card off that the
library has on writes `false`, such as `meta.alarm = false`; switching it on again takes that out. A
name or option of the library can be replaced, but not left empty. An address replaces the library's
as a whole, so when you change one of its fields, the device's point takes over the others, for OPC
UA with the device's own namespace numbers. A field you clear gets the library's value again, and an
address that is the same as the library's goes out of the file. To leave out a field that the
library has, such as an array index, write the address in the **TOML** view.

#### Values in force

An empty field shows the value that applies instead, with where it comes from: *From the point*,
*From pump-v2* (a library), *From the device*, *From the connector*, or *Default: 2 s*. The values
resolve as the connectors resolve them (contract §5.3 and §5.5). A folded section opens by itself
when a value inside it is set or has a problem, and stays open until you close the drawer.

A duration without a unit is in seconds, and the field adds the unit: `10` becomes `10s`.

A problem shows under its field, and is marked at the point's row, the device's tab or list entry,
and the button that opens the drawer where the field is.

#### Drawers

**Connector settings**, **Device settings** and **Library settings** open as bottom drawers, with
each section's title on the left of its fields:

- *Connector settings*: the service (protocol, service name, log level), the data reporting
  defaults, which each point can change for itself, the protocol's `[connection]` settings (for OPC
  UA the client, with the default security as one choice), and Advanced: the output, requests in
  flight, the MQTT broker, timeouts, the point library path (folders, separated by commas), and the
  measurement names of grouped output. *Group by* shows the duration its policy needs: *Window* for
  frame, *Every* for sample. A deprecated default security shows the switch that allows it, and the
  switch goes with it when you choose another one. Another protocol gives every device and point a
  new address, so the drawer asks first. In a file without a protocol, the one you choose is added
  and the rest stays as it is.
- *Device settings*: the connection (for OPC UA the endpoint, the security as one choice of policy
  and mode, and the sign-in: anonymous, user and password, or certificate; for Modbus the transport
  and only its fields), the device's name, type and point libraries in order, in grouped output the
  measurement type, fragment and series for all its points, the [connection
  alarm](#connection-alarm), and Advanced, which starts with the device's data reporting: cyclic
  read rate, sampling interval and Transmit, where empty fields use the connector settings. Advanced
  names its fields while it is closed, and opens when one of them is set. **Delete device** at the
  end asks first. Apply removes the keys of the sign-in or transport not chosen.
- *Library settings*: the protocol, device type, version, description and, for OPC UA, the
  namespace table.

A drawer edits a copy and checks it as you type. **Apply** writes the changes as one edit, Cancel
drops them, and Escape asks first when changes are not applied. A click outside doesn't close a
drawer.

The editor's dialogs that confirm something, such as deleting points, stay dialogs.

#### Connection alarm

In Device settings, **Connection alarm** raises an alarm while the device is not connected
([flows/README.md](../flows/README.md), "Connection alarms"). It is off at first. Switched on, it
writes `meta = { alarm = {} }` to the device, and the flow's defaults apply: the alarm `link_alarm`
with the severity major, after the device was not connected for a minute. You can change:

- **When**: *Not connected*, *Disconnected only* or *Degraded only*.
- **Severity**, **Text** and **Type**, as for a point's alarm. Give it a type that no alarm of the
  device's points has: the flow keeps only one of the two, and the editor warns.
- **Raise after**: how long the state must last. **Repeat after**: how long the alarm isn't raised
  again after that; `0` turns it off. Both are a number with `ms`, `s`, `m` or `h`. Anything else
  keeps the file from being installed.

**Another alarm** adds a second one, for example critical after an hour. The flow skips an alarm
with a setting it can't use without saying so; the editor says which. tedge-dot 0.1.0 and older
don't raise connection alarms, and the pane warns when the gateway has one of them.

#### Add device

**Add device** opens a bottom drawer with three steps, **Connect**, **Points** and **Review**:

- **Connect**: the device's name, unique in the file, and its connection, as Device settings ask for
  it. The device goes into the open file and has that file's protocol, which the step names. For
  another protocol, open or add another file first.
- **Points**: from the server, a library or a list. You can also leave them out: **Next** works
  without points, and **Add points** adds them to the device later.
  - *Browse server* (OPC UA) shows the newest namespace file of the device's endpoint, with the
    tree and the table of [Browse server](#browse-server); choose another file, such as one scanned
    from a device of the same model. With points from it, the device also gets the file's namespace
    table. Add device sends nothing to the gateway, so it can't scan a new server. For a device no
    namespace file covers, go on without points and **Install**, then use **Add points**, **Browse
    server**, **Scan the device**, and install again.
  - *Library* references a point library of the protocol, as Device settings do.
  - *Paste a list* (Modbus, OPC UA and SNMP) takes rows from a spreadsheet (see
    [Point lists](#point-lists)).

  For points from the server, and list rows without an In Cumulocity cell, the step suggests what
  each becomes in Cumulocity, by rules: a method a Method, a writable value a Parameter without a
  measurement, a boolean whose name has a word starting with *alarm*, *fault*, *error* or *trip* an
  Alarm, another number or boolean a Measurement, and a text an Event. Change a server point's
  suggestion in its row; a list sets it in its In Cumulocity column. An alarm on a number or a text
  says *Value needed*: enter its limit or value in the point's drawer after **Add**. Users who may
  add repository entries can tick **Save as library**: Add then creates the library
  `tedge-dot-points.<protocol>.<name>` in the repository first, and the device references it instead
  of holding the points. If the library can't be saved, nothing is added.
- **Review** shows the connection, the points with what each becomes, or *None yet* and how to add
  them, how many alarms need a value, how many rows of a list were left out, and the file.

**Add** writes the device at the end of the file as one edit and opens it. Nothing changes on the
gateway until Install, and nothing in the repository until Save, except the library Save as library
creates.

#### Point lists

Paste a list and **Export**, in the bar of a selection, use the same columns: **Point**,
**Address**, **Type**, **Unit**, **Scale**, **In Cumulocity** and **Access**. Point and Address are
needed; the other columns are optional and may come in any order, with headers in any case. **Name**
and **Tag** also count as Point, **Register**, **Node ID** and **OID** as Address, and **Factor** as
Scale. The preview names the columns it doesn't use, such as a comment. Cells are separated by tabs,
as a spreadsheet copies them, or the file is CSV with `,` or `;`. Lists work for Modbus, OPC UA and
SNMP.

```text
Point,Address,Type,Unit,Scale,In Cumulocity,Access
flow,40001,uint16,l/min,0.1,Measurement,read
pumpFault,10003,,,,Alarm,read
speedSetpoint,holding 10,float32,rpm,,Parameter,read_write
```

For Modbus, an address is a table and a 0-based address (`holding 10`, `coil 3`), or a register
number of five or six digits: `0xxxx` are coils, `1xxxx` discrete inputs, `3xxxx` input registers
and `4xxxx` holding registers, each minus 1, so `40001` is `holding 0`. A register row without a
type reads a `uint16` and says so; coils and discrete inputs are `bool`. Scale becomes
`transform.multiplier`. Without an Access, a point is read, or read and written when it is a
parameter the connector can write.

The preview checks every row, shows the type, unit and scale it got, and says why a row is left out,
such as a missing type for OPC UA and SNMP, writing to an input register, or an id used twice.
**Download template** gives the header and an example row for the protocol. **Export** writes the
selected points with a comma, for a spreadsheet or another device; for all of a device's points,
select all rows first. A list holds only its seven columns. A point you paste back is without its
other settings, such as its name, its intervals, its measurement names, and an alarm's limit,
severity and text; an alarm on a number says *Value needed*. *In Cumulocity* holds only the first of
measurement, alarm, event and parameter: a measurement that also raises an alarm comes back without
the alarm. It is empty for a *Not sent* point, which gets a suggestion when you paste it. Points a
list can't hold, such as methods, Modbus bit fields and SNMP traps, are left out.

#### Last values

On a gateway's OT connectors tab, the points table shows each point's last value as Cumulocity holds
it, and the point's drawer shows it below its cards: a measurement's value and time, an alarm that
stands with its severity and since when, the newest event, a parameter's value and a method's newest
call. The values come from the child device thin-edge.io registers for each device, with the
external ID `<gateway's c8y_Serial>:device:<device name>`, and follow the point's names in force.
The shown device's values update as Cumulocity gets new data; the other devices are read once for
their states. A cell is empty while the values load, when they can't be read, and for a device
Cumulocity doesn't know yet.

The latest measurements come from the device's managed object where the tenant provides them, else
from the newest 100 measurements the device sent with a time in the last 10 minutes. A point with
none among them shows *No current value*, even when Cumulocity holds an older one, and gets its
value with the next measurement. An OPC UA value that is read by subscription and doesn't change is
such a case: its measurement carries the time of the last change.

Last values need read access to the inventory, measurements, alarms, events and device control.
Under Management, the editor has no gateway, so it shows no last values or device states.

#### Writes and passwords

A form edit changes only the lines it concerns, so the file keeps its comments and layout. A comment
directly above a device or a point stays with it. New devices and points are added at the end of
their device's section in the config builder's layout. Removing a device or point also removes the
comments inside its section. If an edit cannot be written into the file that way, the editor asks
before it rewrites the whole file in the standard layout, and says how many comment lines that
drops. Files open in the form, except files with a syntax error, which open in TOML with the error
marked.

Passwords, tokens and communities a file holds as plain text are hidden on screen: the form shows
them as a password field with a button that shows the value, the TOML view blurs them until you
switch on **Show passwords**, for the open file only. The OT connectors tab does the same in its
editor and shows dots in its Changes and History views. The file itself keeps the value, so everyone
who can read the repository entry or the file on the gateway can read it; a `password_file` on the
gateway keeps it out of the file.

### Saving and sending

**Save** stores the file in the repository only; gateways keep their copy until it is sent.
**Save and send** saves and then opens *Send to a gateway* for the saved entry
([Declaring a file on a gateway](#declaring-a-file-on-a-gateway)). When the editor was opened
from a scan of a gateway, the button sends to that gateway without asking which one; libraries
the connector file needs and the gateway lacks are sent first. To change a gateway's file without
a repository entry, use its [OT connectors tab](#the-ot-connectors-tab).

### What the editor checks

Before saving, the editor validates the file with the same code as the docs site's config
builder: TOML syntax, then the contract schema (`doc/contract/schemas/config.schema.json`) and
each protocol's address shapes. Syntax errors are marked at their line; schema errors are listed
with the key they concern, for example `device "Pump01" › point "flow" › datatype`.

For OPC UA, it also makes the security checks the connector makes before it connects ([OPC UA
connector spec §3.3](connectors/opcua-connector-spec.md#33-policy-and-mode)): a policy or mode it
does not know, a deprecated policy without `allow_deprecated_security`, the mode `none` with a
secure policy, and `sign` or `sign_and_encrypt` with the policy `None`. The error shows at the field
that sets the value, which may be in `[connection]` when the device takes its setting from there.

An address must say what to read, as the connectors refuse the whole file for an incomplete one. The
editor shows *Required* at each missing field:

| Protocol | An address needs |
|---|---|
| Modbus | `table` and `address` |
| OPC UA | `node_id`, or `namespace` and `identifier`; for a method `object_id` and `method_id` |
| CAN bus | `message_name` and `signal_name` |
| CANopen | `index` |
| PROFIBUS | `direction` and `byte_offset` |
| SNMP | `oid` or `trap` |
| AVEVA PI | exactly one of `tag`, `path` and `web_id` |

When the address comes from a library, the error shows at the device's own point with that id, or at
the device's **Point libraries**. It is only a warning while the editor doesn't know one of the
device's libraries. Points and devices with `enabled = false` aren't checked, as the connectors skip
them.

Grouping needs a duration, as the connectors refuse the file without one: `every` with
`by = "sample"` (or an `aggregate`), and `window` with `by = "frame"`. The editor checks the
grouping that applies to each enabled point, so the policy can be in `[connector]` and the duration
at each device or point. The error shows once, where the policy is set. In a point library it is
only a warning, because the device that uses the library can set the duration. A key of another
policy, such as `every` with `by = "time"`, and a duration out of range (`every` from 100 ms to 1 h,
`window` from 1 ms to 60 s) are errors, too.

A point with aggregates can't have a report policy, such as an `on_change` or a `max_interval`, since
an aggregate uses every reading. The editor checks what applies to each enabled point and shows the
error once, at the level that sets the later value. In one `report` table, `max_interval` must be
longer than `min_interval`. When the two come from different levels, tedge-dot accepts the file and
uses twice `min_interval`, so the editor only warns.

In grouped output, two points of a device with the same measurement type, fragment and series
overwrite each other's values, for example with one series for the whole device. The editor warns.
When one of the two has aggregates, tedge-dot refuses the file, so that is an error.

Every name in a device's `points_from` must be a point library that exists for the file's
protocol: one in the repository, or one the tedge-dot packages install (see
[Point libraries](#point-libraries)). A path is refused, because Cumulocity can neither deliver
nor check the file it names. Like a schema error, an unknown reference keeps *Save* disabled.

A method point (`access = "call_method"`) takes no value settings: `datatype`, `poll_interval`,
`subscribe` and the other fields that describe a value are refused with "does not apply to a
call_method point", as the connectors refuse them. For OPC UA, the method address keys (`object_id`,
`method_id`, `inputs`) apply only to a method point, and the variable keys not to one. A point
without `access` is read, so they are refused there, too, unless it patches a library's method
point. For that, the editor looks at the libraries the device lists, and reports nothing when it
doesn't know one of them. In a library, it shows a warning, as another library of the device can
have the method. A point that patches a library's point keeps the library's settings, except for an
address of its own, which replaces the library's as a whole. To read a library's method as a value,
give the point its own node ID and data type, for example with **Browse**; without a node ID, the
editor says that it needs its own. A library's value that has a data type can't become a method: the
data type stays, and the connectors refuse the file.

The check cannot see what only the gateway knows, such as whether a file named by a setting can
be read. **A file that tedge-dot refuses still counts as installed in Cumulocity**: the connector
logs the problem and keeps its previous configuration until the next restart, after which it
stays stopped until the file is fixed. Check the connector after sending a file that changes file
paths.

## Point libraries

A point library (contract §3.4) is the point list of one device type, without connection data:
a `[library]` table with the protocol and optionally the device type, and `[[point]]` entries with
the same fields as a device's points. A device lists the libraries it inherits from in
`points_from`; tedge-dot applies them in order, then the device's own points, and a point with an
id that exists patches it.

The second list on the OT connectors page holds the repository's libraries, with the same actions
as connector files: **Add point library**, **Upload point library**, **Edit**, **Duplicate**,
**Send to a gateway**, **Send to a group** and **Delete**. Deleting a library that connector entries
reference names those entries first, because they cannot be saved again while the reference
stays.

In the editor, a library has a library name instead of a file name. Its form shows its points in
the points table and the point's drawer, as a connector file shows a device's, without devices, a
connection line or last values. **Library settings**, a bottom drawer, hold the protocol and the
`[library]` settings: device type, version, description, and for OPC UA the namespaces. The
protocol and the name are fixed once the library is saved, because its type and its folder on
gateways name them.

In a connector file, Device settings list each device's **Point libraries** in order: add a
library from the ones available for the protocol, move it up or down, or remove it. The points
table shows the points the device inherits, marked with their library; their drawer is read-only.
*Override* adds a point with the same id to the device, which patches the library's point; the
device's own points that override one are marked. A device without its own type shows the type it
inherits from its first library that declares one.

The tedge-dot packages install a `demo-sim` library for each protocol in
`/usr/share/tedge-dot/points.d`. The plugin knows the libraries of its own tedge-dot version:
connector files can reference them without a repository entry, and they are never sent. A
repository library of the same name takes their place, as on the gateway.

Sending a connector file to a gateway brings the repository libraries it references. The ones the
gateway does not support yet are declared in the same edit as the connector file, with one
confirmation, and sent before it. A library the gateway already supports is not sent again; send
the library itself to update it. tedge-dot re-reads the libraries its connector files reference,
so a new version applies without a restart.

A group send stays one bulk operation and adds no files: its check also lists the devices that
lack a library the file references, and reminds you to send changed libraries to the group
first.

## Points from a namespace scan

Instead of copying node IDs from an OPC UA client, take a device's or a library's points from a
scan of the server. The third list on the OT connectors page, **Namespaces**, holds the scans
stored in Cumulocity ([namespace files](namespace-files.md)):

- **Scan address space** asks a gateway to scan one of its OPC UA devices, with the device's own
  connection settings, and adds the result to the list. The gateway needs
  [opcua-scan](namespace-files.md#install-opcua-scan). A scope (start node, depth, include and
  exclude patterns, node classes, children per node) keeps large address spaces manageable. A
  device keeps one namespace file: a new scan replaces the previous one once it succeeds.
- **Upload namespace file** stores a file written by
  `opcua-scan browse ... --output tedge-dot-namespace` elsewhere, such as on a laptop. It replaces
  an earlier upload of the same server.
- **Create library** opens a new point library in the editor, not saved, with the scan's protocol
  and namespace table, named after the scanned device, and [Browse server](#browse-server) open on
  that scan. **Cancel** in the drawer leaves the library without points. Saving it offers to send it
  to the gateway that made the scan.
- **Download** saves a file as `.json.gz`, and **Delete** removes it. Libraries made from it stay.

### Browse server

In the editor of an OPC UA connector file, **Add points** above a device's points has **Browse
server**; an OPC UA library has it too. It opens a bottom drawer with the nodes of a namespace file
on the left and the points the ticked nodes give on the right, or below them on a narrow screen.

The drawer opens the newest namespace file of the device's server, found by its endpoint; in a
library on a gateway's tab, the one of a device there that uses the library. **Namespace file** at
the top offers the others of the protocol, each with its device, endpoint and date. Without a file
of the server, the drawer says so and opens the newest one; without any, it says *No namespace file
yet*. **Upload** stores a file and opens it. A file you pick starts without ticks.

On a gateway's tab, the drawer can scan: **Scan the device** when no file of its server exists, and
**Scan again** beside the open one. The scan dialog starts with the device the open file was made
from when the file is of the device's server, and otherwise with the device you edit. The new file opens, and after Scan again, what you ticked or changed at nodes it still has
stays. If you close the dialog before the scan ends, the new file is only listed. In place of a
scan, the drawer says when the device has to be installed first, or when the gateway can't scan.
Under Management and in Add device, there is no scan.

The tree opens at `Objects`. Search by name or browse path; **With points only** hides the nodes
that give none. Below the rows stand the current node's path, description, data type and unit, its
value when scanned, or why it gives no point (an array, a property, an unsupported type). A
*truncated* mark at a branch says that the scan did not read all of it, and why: its depth ended
there, the node has more children than it reads, or reading them failed.

- Tick a variable to take its point, or an object to take the points of the variables below it. A
  structure gives one point per field.
- Methods are actions, not values: tick a method itself to add its `call_method` point, which
  Cumulocity can then trigger with a `c8y_CallMethod` operation. An object with nothing but methods
  below it takes those.
- The server's own diagnostics, the object `Server` (`i=2253`) marked *Diagnostics*, come only with
  a tick on that object or below it.
- What the device reads already is ticked and can't be changed: its row says *On the device*, or
  names the library the point comes from. It is found by its address, however the address is
  written.

**Points** lists each new point with its ID, data type and address, what it becomes in Cumulocity,
and its names there. Change the ID in its row, or remove the point, which unticks its node.

- **In Cumulocity** has a toggle per kind: measurement, alarm, event and parameter, in any
  combination tedge-dot allows. It starts as Add device suggests. Measurement is off for a text
  value. A point with all kinds off says *Not sent*; a method says *Called from Cumulocity*.
- **Names** has a line per kind: the measurement's type, fragment and series, the alarm's type,
  severity and condition, the event's type and condition, or *every sample*, and the parameter's
  set and key. Names the point sets itself are bold. Gray ones come from a library, the device,
  the file or the defaults.
  A click on a line opens the fields of the point's drawer for that kind, and what you set there
  goes into the new point.
- *To fix*: an ID that is empty, used twice, or one the device has already, also from a library, and
  a set name, key or fragment with characters other than letters, digits and `_`. **Add** stays
  disabled while any is left. A click on their number shows only these rows.
- *Warnings*: an alarm without its limit (*Value needed*), and in grouped output a series that two
  points write, also with the device's own points, or a key used twice in a set. They don't stop
  Add. A click on their number shows only these rows.

Of more than 100 points, the list shows the first 100 and **Show more**. Of more than 5,000, only
the points you changed have their names checked, and Preview shows the first 5,000.

**Preview** shows what Add creates in Cumulocity, nested as Cumulocity stores it: measurements with
their fragments and series, parameter sets with their keys, and the alarm and event types, each
with the points that give it. Next to each kind is the JSON of one entry, with the scanned value, or
`…` without one. With more than one measurement type or set, each is a row to open. A fragment or
set shows 3 entries and **Show more**.

**Add**, which says how many points it takes, writes them after the device's or library's own, as
one edit. Their addresses use the
numbering of its namespace table, which gets the namespaces it lacks; without a table, it gets the
scan's. Nothing is sent before Install. **Cancel** leaves the file unchanged, and Escape asks first
when nodes are ticked.

The tree is one tab stop. The up and down arrow keys, Home and End move between rows, the right
arrow key opens a row or goes into it, the left arrow key closes it or goes up, and Space ticks the
current node.

Settings for all points of a device, such as the sampling interval, the cyclic read rate and the
measurement type and fragment, are in Device settings; a new point's own settings are in its drawer.
To set the address of a single point, use **Browse** in its drawer; to add a device with points from
a scan, use [Add device](#add-device).

## The OT connectors tab

Every device that supports the configuration type `tedge-configuration-plugin` gets an **OT
connectors** tab after Configuration: thin-edge.io gateways, and child devices that run their own
thin-edge.io agent. It shows the gateway's connector files and point libraries next to an editor,
so you can change a file and install it without a repository entry.

The list holds the files the gateway manages, connector files first, then point libraries. Each
shows its status:

- **Written** and a time: the last install succeeded, and the file is the one Cumulocity sent.
- **Read** and a time: the newest snapshot, when no send is newer, or the gateway's file differs
  from what was sent, or the file Cumulocity sent can't be read any more.
- **Reading** or **Installing** while a snapshot request or an install runs.
- **Install failed** after a failed send, until the next one.
- **Not on gateway**: the file is declared, but the gateway has no file at its path. The pane shows
  the path and offers **Create file** and **Remove declaration**. Content the tab has from an
  earlier send or snapshot stays below them: change it and *Install* to create the file again. A
  change made while the declaration is being removed stays, as a new file, also when the removal
  fails while waiting for the gateway.
- **Not read**: Cumulocity has no content for the file yet. Selecting it reads it.
- **1 change**, **2 changes** and so on: unsent changes in this browser.

Selecting a file opens it in the pane, in the editor's **Form** and **TOML** views with the editor's
checks. The page's address names the open file, so a reload or a bookmark opens it again, and a link
to another file opens that one. Above them, the pane shows the file's status, path and service, and
where its content came from, such as a repository entry. **Check data** opens the measurements of
the device the form shows, or the gateway's child devices for a point library and for a device
Cumulocity doesn't know yet, and **Sync from gateway** reads the file again; when a read fails, the
pane shows the gateway's reason. **Changes** compares your changes with the gateway's file, with
their number. **History** lists the file's newest snapshots. Select one to see what changed since
the one before it, by device and point, with its text below. **Open in editor** makes that version a
change, which you install like any other; it asks first when it would replace unsent changes.

There is no *Get snapshot* step: the tab shows what Cumulocity already has, the file of the last
successful send or the newest snapshot. It asks the gateway for a snapshot only for a selected
file it has no content for, right after an install, and on *Sync from gateway*. Each request is an
operation in your name. When the file of the last install can't be read any more, for example
because its repository entry was deleted, the pane says **Not read**, and *Sync from gateway*
reads the gateway's file.

Changes stay in your browser until you install or discard them, also over a reload. They are kept
per tenant, user, gateway and file, and the pane says when the gateway's file changed since your
change started. **Discard** drops them.

A change is what you did to one point, to a device's settings or to the file's, however many keys it
touches; a device added or removed is one change, and so is a new file. The number beside
**Install** opens a list of the changes, by device and point. Until they are installed, the form
marks them: a changed point has an orange edge in the table, and a card you switched on says **New**
in the point's drawer. While the file has problems, **Install** is disabled, and their number beside
it leads to the list.

The pane's menu adds:

- **Replace with repository entry**: pick one of the repository entries of the file's type, for
  the gateway's device type or for no device type. The list shows the newest first and loads more
  as you scroll; search finds entries by name. The dialog shows how the entry differs from the
  pane's content, and **Replace** makes it a change.
- **Replace with uploaded file**: a `.toml` file from your computer becomes a change.
- **Save to repository**: the file as the pane shows it becomes a new repository entry.
- **Download**: the file as the pane shows it.

### Installing a file

**Install** sends the change in steps that the pane shows, each with its operation and a link to
the gateway's Control tab:

1. **Check**: the editor's checks and the [checks against the gateway](#checks-against-the-gateway).
   A problem stops the install.
2. **Declare**: a file the gateway doesn't manage yet is declared first, with the libraries it
   needs ([Declaring a file on a gateway](#declaring-a-file-on-a-gateway)). *Already declared*
   when it is.
3. **Libraries**: point libraries the connector file references and the gateway lacks are sent
   first: those it doesn't manage yet, and those it manages without a send or snapshot showing
   them there, as after a failed library send. A send of one that is still running is followed,
   not repeated.
4. **Send**: one `c8y_DownloadConfigFile` operation. A repository entry you didn't change is sent
   with its own file. Anything else is uploaded first, as a binary of type `tedge-dot-install`.
5. **Read back**: a snapshot of the file, also after a failed send, so the pane shows what the
   gateway has.

Install asks once before it changes anything. It shows the entries a new file adds to the gateway's
list, `tedge-configuration-plugin.toml`, measurements that a changed connector file renames or
removes compared with the gateway's file (they start new series in Cumulocity), and warnings. A send
the gateway hasn't picked up after 15 seconds says that it waits for the gateway; after 5 minutes it
shows as pending, not as failed, and leaving the tab doesn't stop it. When the gateway connects
later and takes it, the step and the result follow while the tab is open. While a library's send is
pending, the file itself waits: **Install** again once the gateway has the library, and the install
follows that send instead of repeating it. A failed send shows the gateway's reason, and the change
stays for **Retry** or **Edit**. The tab installs one file at a time: select another file meanwhile,
and the install keeps its steps with its own file. A change you make while a file installs stays as
a change. A reload or another browser shows a running install as Installing.

When a send succeeds or fails, the tab deletes the `tedge-dot-install` binaries of the file's
earlier sends. It keeps the one the last successful send used, which Cumulocity links to as the
gateway's current file, and a failed one after it.

### Adding a file

**Add file** adds a connector file or a point library. Give it a name, and a library its protocol:
the dialog shows an example of a name and the path, and refuses a name that isn't valid or that the
gateway already manages. Start from:

- the protocol's **example**;
- a **repository entry** of the kind, for the gateway's device type or for no device type, picked
  from the same list as in **Replace with repository entry**;
- a file you **upload**, whose name is used until you type one;
- a file **copied from another gateway**: the newest snapshot of one of its files of the kind.
  Nothing is requested from that gateway.
- a **file already on the gateway**, such as a packaged `modbus.toml`. The file is declared and
  read. Its content stays as it is. If the gateway has no such file, the tab shows it as **Not on
  gateway**, and **Remove declaration** takes the declaration back.

*Create* adds the file to the list as a change, marked **New**, and *Install* declares and sends
it. A new connector file's service name follows its name, `tedge-dot-<name>`, also when a copied
file used `tedge-dot-<its file name>`. For a file that is declared but **Not on
gateway**, **Create file** in the pane has the same starts, with its name fixed, and asks for the
protocol of a connector file. **Remove declaration** takes its entry out of the gateway's list of
managed files, and the file leaves the list ([Removing a
declaration](#removing-a-declaration)). It deletes no file on the gateway.

When a first install declared a new file and then failed to send it, **Discard** drops the change
and reads the file from the gateway. If it isn't there, the file shows as **Not on gateway**, and
you can remove its declaration.

### Checks against the gateway

Besides the editor's checks, the tab knows the gateway's other files and software:

- A service name another connector file of the gateway uses is a problem, with a button to use
  `tedge-dot-<name>`: two connectors with one service name keep knocking each other off the
  broker.
- A device name another connector file of the gateway uses is a warning.
- Install loads the newest content of the other connector files first. One it can't read is a
  warning, as the checks couldn't cover it; files Not on gateway are left out.
- Point libraries count as known when tedge-dot ships them, the repository holds them or the
  gateway manages them. Another name is a warning, as the gateway may have the file anyway.
- tedge-dot before 0.0.13 applies a changed file only after a restart, and thin-edge.io before 2.1
  doesn't create the folder for a protocol's first library. tedge-dot 0.1.0 and older don't raise an
  alarm on a device's connection. All are warnings.
- When Cumulocity reports the gateway as unavailable, the pane says since when it is offline, and an
  install waits for it to connect.

**Add points**, **Browse server** in the pane's editor adds points from the gateway's [namespace
files](#points-from-a-namespace-scan) in a drawer, without leaving the tab. It also scans a device
that has no file yet, or scans one again. The tab doesn't list the namespace files: the OT
connectors page does, with Create library, Download and Delete.

## Declaring a file on a gateway

thin-edge.io's file plugin manages the files listed in
`/etc/tedge/plugins/tedge-configuration-plugin.toml`, and supports that list itself as the type
`tedge-configuration-plugin`. To declare the connector file `<name>` (and the libraries it needs),
the plugin:

1. requests a snapshot of `tedge-configuration-plugin` from the gateway;
2. stops if the list already has `/etc/tedge/plugins/ot/<name>.toml` under another type, or the
   type `tedge-dot-<name>` for another path;
3. shows the entry it will append and waits for your confirmation:

   ```toml
   # Added by the tedge-dot OT connectors plugin for Device Management
   [[files]]
   path = '/etc/tedge/plugins/ot/<name>.toml'
   type = 'tedge-dot-<name>'
   user = 'tedge'
   group = 'tedge'
   mode = 0o644
   ```

   A point library's entry also sets `parent_user = 'tedge'`, `parent_group = 'tedge'` and
   `parent_mode = 0o755`, so the file plugin creates its protocol folder in `points.d` when the
   first library of that protocol arrives (thin-edge.io 2.1). Every file the send needs is in one
   entry list and one confirmation.

4. stops, sending nothing, if a newer snapshot of the list was taken since step 1, such as for a
   change from another browser, and otherwise sends the extended list back, leaving everything else
   in it unchanged byte for byte, and removes the temporary upload once the send succeeded or
   failed;
5. waits until the gateway supports every new type. Then the tab's install, or a send from the OT
   connectors page or the editor, sends the libraries and the file.

### Removing a declaration

**Remove declaration**, for a file that is **Not on gateway**, works the other way round: it
requests a snapshot of the list, shows the entry it will take out, and after your confirmation
sends the list back without it, then waits until the gateway no longer supports the type. It takes
out the entry, the plugin's comment above it and one blank line, and leaves the rest of the list
unchanged byte for byte. It stops, sending nothing, if the type is declared for another path or more
than once, or if the list is written in a way it can't take the entry out of cleanly, such as an
inline array; change such a list by hand. No file on the gateway is deleted. In one browser tab,
declarations and removals of a gateway run one at a time: one that starts while another runs waits
for it. Across browsers, both stop as in step 4 when the list was read again. If the gateway still
supports the type when the wait ends, the tab says so; **Remove declaration** again later waits for
the gateway without sending anything.

## Moving from a file declared by hand

A connector file already declared with the type `tedge-dot-<name>` shows up on the OT connectors
tab as it is. One declared under another type keeps working in the Configuration tab, but the tab
doesn't list it, and this plugin refuses to declare its path a second time. Rename its type in
`tedge-configuration-plugin.toml` to `tedge-dot-<name>` to manage it here.
