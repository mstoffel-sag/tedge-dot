## ADDED Requirements

### Requirement: Browse server in a drawer
Add points, Browse server SHALL open a bottom drawer for the open device or library, with the nodes
of a namespace file on the left and the points the ticked nodes give on the right, or below on a
narrow screen. It SHALL open with a file for that device or library, without asking for a gateway, a
file or a device. The same nodes SHALL give the same points as in Add device, with the same
suggestions of what each becomes in Cumulocity. Add SHALL write them after the device's or library's
own points, as one form edit. Their addresses SHALL be in the numbering of its namespace table,
which gets the namespaces it lacks; without a table, it SHALL get the one of the namespace file.
Nothing SHALL change on the gateway and in the repository.

What the device reads already SHALL not be added again. A node that a point of the device reads, its
own or one of a library it uses, SHALL show as ticked, SHALL not be changeable, and SHALL say On the
device or name the library. It SHALL be found by its address, however the address is written, in the
numbering of the table it belongs to. Of a structure with some fields read already, a tick SHALL
take the others. In a library's form, the same SHALL hold for the library's points.

#### Scenario: Points for a device
- **WHEN** a user chooses Add points and Browse server for Pump01 on the tab of `gw-1`, ticks `Flow` and `PumpFault` and chooses Add
- **THEN** the device's page stays, the table shows both as new points of Pump01, as a measurement and an alarm, and the TOML view has them after Pump01's other points

#### Scenario: Same points as in Add device
- **WHEN** a user ticks the same 25 nodes in Add device and in Browse server
- **THEN** both show the same points, each with the same suggestion in In Cumulocity

#### Scenario: Node the device reads
- **WHEN** Pump01 has a point for `Flow`, and a user ticks the folder `Pump01`, which holds `Flow` and `Pressure`
- **THEN** `Flow` says On the device, and only `Pressure` comes into the table

#### Scenario: Node a library reads
- **WHEN** Pump01 uses `pump-v2`, whose namespace table has another order than the namespace file's and which reads `Flow`
- **THEN** `Flow` shows as ticked with In pump-v2, and can't be added

#### Scenario: Address as namespace and identifier
- **WHEN** Pump01 has a point with `address = { namespace = 2, identifier = "Flow" }`
- **THEN** the node `ns=2;s=Flow` says On the device

#### Scenario: Namespace the device's table lacks
- **WHEN** a user adds a node of the namespace `urn:acme:line` to a device whose table has only `urn:acme:plc`
- **THEN** the table gets `urn:acme:line` at its end, and the points the device had keep their addresses

#### Scenario: Ticks dropped
- **WHEN** a user ticks three nodes and presses Escape
- **THEN** the drawer asks before it drops them, and Keep editing leaves the three ticked

### Requirement: Points from a namespace file
In Browse server and in Add device, the table of the points from ticked nodes SHALL show each
point's ID with its data type, unit and address below it, what it becomes in Cumulocity as one
toggle per kind, and the names it gets there (Requirement "Names of new points"), and SHALL say how
many there are. The user SHALL be able to change the ID, to turn each kind on or off, and to remove
the point, which unticks it in the tree. Unticking a point SHALL drop what the user changed at it.

An ID that is empty, that two points in the table have, or that the device has already, also from a
library, SHALL be marked at its row with the reason, and Add or Next SHALL stay disabled. The number
of rows to fix SHALL show above the table, as a button that shows only them. The plugin SHALL not
change an ID by itself. An alarm that has no limit or value yet SHALL say Value needed as a warning
and SHALL not keep Add disabled, as the value can also be entered in the point's drawer later. Of
more than 100 points, the table SHALL show the first 100 and offer Show more.

#### Scenario: ID in use
- **WHEN** Pump01 has a point `temperature` that reads another node, and a user ticks a node that gives the ID `temperature`
- **THEN** its row says that the device has that ID, Add is disabled, and both end once the user enters `motor_temperature`

#### Scenario: ID of a library's point
- **WHEN** the ID is the one of a point Pump01 gets from `pump-v2`
- **THEN** the row says so and Add is disabled, as the new point would change the library's

#### Scenario: Two IDs to change among many
- **WHEN** 130 points are ticked, and the 20th and the 120th have the same ID
- **THEN** 2 to fix stands above the table, and a click on it shows these two rows

#### Scenario: Last row to fix removed
- **WHEN** only the rows to fix are shown and the user removes the last of them
- **THEN** all rows show again, and the focus is on Remove of the row that took its place

#### Scenario: Number set to Alarm
- **WHEN** a user turns on Alarm for `Pressure` (Double) in Browse server and chooses Add
- **THEN** its row said Value needed, the point is added, and the file shows 1 problem at that alarm until the limit is set

#### Scenario: Remove a point
- **WHEN** a user removes `mode` from the table while the tree shows a search that hides its node
- **THEN** the point is gone, and its node isn't ticked when the search is cleared

### Requirement: Names of new points
For each kind a point from a ticked node has, its row SHALL show one line with the names it gets in
Cumulocity: a measurement's type, fragment and series; each alarm's type, severity and condition;
each event's type and condition, or that it is raised for every sample; a parameter's set and key
for each set, or its fragment. A name the point sets itself SHALL stand out from one it inherits or
takes by default, as a legend above the table says. A point with no kind SHALL say Not sent, and a method point SHALL show Method only.

The kind toggles SHALL allow every combination of measurement, alarm, event and parameter. The
measurement toggle SHALL be disabled for a value that is neither a number nor a boolean. A line SHALL
open the fields of its kind as the point's drawer has them, with where each value comes from. What
the user enters there SHALL be written to the new point's `meta` at Add, never to the device's or
the connector's settings.

A set name or a parameter fragment that has other characters than letters, digits and `_` SHALL be
marked at its line and count as to fix, as the flows skip it. So SHALL a key whose name in the set,
the whole key or its part after the set, has other characters or another dot, as the flows publish
it under the point's ID instead. Two points that get the same type,
fragment and series in grouped output, including a point the device has, and two points with the
same key in one set, SHALL be marked at both lines as warnings that don't keep Add disabled. The
number of rows with warnings SHALL show above the table next to the rows to fix, as a button that
shows only them. Of more than 5,000 new points, only those the user changed SHALL have their names
checked, so that a tick on a large folder stays quick.

#### Scenario: Measurement and alarm
- **WHEN** a user turns on the alarm toggle of `hydraulics_pressure`, a measurement
- **THEN** its row has a measurement line and the line `hydraulics_pressure_alarm · major · above`, and Add writes both to the point's `meta`

#### Scenario: Own series
- **WHEN** a user opens the measurement line of `motor_temperature` and enters the series `Temperature`
- **THEN** the line shows `Temperature` as the point's own and the type and fragment as inherited or default, each field says where its value comes from, and Add writes only `meta.measurement.series`

#### Scenario: Same series
- **WHEN** two new points get the series `Temperature` with the same type and fragment
- **THEN** both lines say the other point writes the same series, 2 warnings stands above the table, and Add stays enabled

#### Scenario: Set name with a space
- **WHEN** a user enters the set `press line-2` for a parameter
- **THEN** its line says letters, digits and _ only, 1 to fix stands above the table, and Add is disabled until the name is changed

#### Scenario: Key with a space
- **WHEN** a user enters the key `pump.bad key` for a parameter
- **THEN** its line and the Key field say which characters a key may have, 1 to fix stands above the table, and Add is disabled until the key is changed

#### Scenario: Event for every sample
- **WHEN** a user turns on Every sample in the event fields of `door_open`
- **THEN** its event line and Preview say every sample in place of on change

#### Scenario: Text value
- **WHEN** the node is a String
- **THEN** the measurement toggle is disabled and says why, and the alarm, event and parameter toggles can be turned on

### Requirement: Preview of new points
On a tab next to Points, Preview SHALL show what Add creates in Cumulocity, read-only and nested as
Cumulocity stores it: measurements by type, each holding its fragments, each holding its series with
the points they come from; parameter sets holding their keys, and literal fragments; alarm and event
types as lists with severity or condition. It SHALL say whether a reading gives one measurement per
point or one per reading. Next to each kind, Preview SHALL show its JSON as Cumulocity stores it for
the open entry, with the value when scanned where the namespace file has one, and a placeholder
otherwise. Of more than 5,000 new points, it SHALL show the first 5,000 and say so.

Two points that write one series SHALL show as one series with both points and a warning. A name to
fix SHALL show at its entry. With more than one measurement type or parameter set, each SHALL be a
closed row with its counts and warnings that opens on click, and a fragment or set SHALL show 3
entries and Show more.

#### Scenario: Two fragments in one measurement
- **WHEN** in grouped output, two new points have the fragment `press` and one the fragment `Hydraulics`, all of the type `press`
- **THEN** Preview shows one measurement `press` holding both fragments, and its JSON holds both fragments in one reading

#### Scenario: Many points
- **WHEN** 161 points are ticked, in 3 measurement types and 2 parameter sets
- **THEN** Preview shows 5 closed rows with their counts, and opening one shows 3 entries of each fragment or set and Show more

### Requirement: Choosing a namespace file
Where nodes are picked, in Browse, Browse server and Add device, the newest namespace file of the
device's server SHALL open, and the others of the file's protocol SHALL be offered in a list, each
with the device it was made from, its endpoint and its date in the user's local time. The server
SHALL be found by the endpoint; in a library on a gateway's tab, by the endpoints of the devices
there that use it. Without a file of that server, it SHALL say so and open the newest of the
protocol. Without any file, it SHALL say No namespace file yet. When the list or a file can't be
read, it SHALL say why, and the other files SHALL stay on offer.

Users who may add repository entries SHALL be able to upload a namespace file, which then opens. A
file picked from the list SHALL start without ticks.

#### Scenario: Scan around midnight
- **WHEN** a scan ended on 15 December at 23:30 UTC, and the user's time zone is an hour ahead
- **THEN** the list shows it with 16 December

#### Scenario: Library of two devices
- **WHEN** Mixer and Pump01 of a gateway have namespace files, Pump01 uses `pump-v2`, and a user opens Browse server in the form of `pump-v2` on the gateway's tab
- **THEN** the namespace file of Pump01's server is open, and the list offers the one of Mixer's

### Requirement: Scanning where nodes are picked
On a gateway's tab, Browse and Browse server SHALL offer to scan: Scan the device without a file of
its server, and Scan again beside the date of the open one. The scan dialog SHALL start with the
device the open file was made from, when that gateway made it of the open device's server, or in a
library of the server of a device that uses it. Else it SHALL start with the open device, by the
name the gateway's file gives it, also after a rename that isn't sent yet, and for a library that
several devices use, with none. In place of the scan, it SHALL say to install the
device first when the gateway's files don't have it, also when it is the only device that uses a
library, and that the gateway can't scan when it
doesn't announce `c8y_ScanAddressSpace`. Users who may not send operations SHALL get no offer to
scan, and under Management and in Add device there SHALL be none.

The new file SHALL open. After Scan again, the ticks and changes at nodes it still has SHALL stay.
When the user closed the scan dialog before the scan ended, the new file SHALL only be listed, and
the open one, or the one opening, SHALL stay open and in the list, also when the new one replaced
it. A file the new one replaced SHALL leave the list once the user opens another file.

#### Scenario: First scan
- **WHEN** a user opens Browse server for Pump01, which is installed and has no namespace file, chooses Scan the device and waits for the scan to succeed
- **THEN** the drawer shows the nodes of Pump01's server, and the user never left the gateway's tab

#### Scenario: Scan again with ticks
- **WHEN** a user ticks `Flow` and `Pressure` in Browse server for Pump01, changes the ID of `Flow`, scans again, and the new file has `Flow` and no `Pressure`
- **THEN** `Flow` is ticked with the changed ID, and `Pressure` is gone from the table

#### Scenario: Device not installed yet
- **WHEN** a user adds Pump02 to `opcua-pump.toml` on a gateway's tab and opens Browse server for it before Install
- **THEN** the drawer says to install Pump02 first, and offers the stored namespace files and Upload

#### Scenario: Gateway that can't scan
- **WHEN** the gateway doesn't announce `c8y_ScanAddressSpace`
- **THEN** the drawer says that it can't scan, and offers the stored namespace files and Upload

#### Scenario: Library of a device not installed yet
- **WHEN** Pump02, added to `opcua-pump.toml` before Install, is the only device that uses the library `pump-v2`, and a user opens Browse server in the library's form
- **THEN** the drawer says to install Pump02 first, and offers no scan

#### Scenario: Scan ends while a picked file opens
- **WHEN** a user closes the scan dialog, picks the file of Line2, and the scan ends while that file is still being read
- **THEN** Line2's file opens, and the new file is only listed

#### Scenario: Leave a replaced file
- **WHEN** Scan again ended with its dialog closed, so the replaced file stays open and listed, and the user then opens the new file
- **THEN** the replaced file is no longer in the list

#### Scenario: Scan the device beside another server's file
- **WHEN** Pump01 has no namespace file of its server, Browse server opens the file `gw-1` made of Mixer, and a user chooses Scan the device
- **THEN** the dialog starts with Pump01

#### Scenario: Device renamed in a change
- **WHEN** Pump01 is renamed to Pump1 in a change not sent yet, and a user chooses Scan the device in its Browse server
- **THEN** the drawer offers the scan, and the dialog starts with Pump01, the name the gateway knows

#### Scenario: Scan in a library
- **WHEN** Pump01 and Pump02 use the library `pump-v2`, the open namespace file was made from Pump02, and a user chooses Scan again in the library's form
- **THEN** the dialog starts with Pump02

#### Scenario: Entry under Management
- **WHEN** a user opens Browse server for a device of an entry in the repository
- **THEN** the drawer offers the stored namespace files and Upload, and no scan

### Requirement: New library from a namespace file
Create library in the Namespaces list SHALL open a new library in the editor, not saved, with the
protocol and the namespace table of the namespace file, named after the scanned device as far as a
file name allows, and Browse server open on that file. It SHALL be offered to users who can add
repository entries. Cancel in the drawer SHALL leave the library open without points. Save SHALL
offer to send the library to the gateway that made the scan, as "Creating a file for a gateway"
describes, and for an uploaded namespace file SHALL only save it. An address of the former page
Create from namespace SHALL lead to the OT connectors page.

#### Scenario: Library from a scan
- **WHEN** a user chooses Create library at the scan of `plc-7`, ticks 12 variables and chooses Add
- **THEN** the editor shows a new OPC UA library `plc-7` with the 12 points and `[library] namespaces`, not saved

#### Scenario: Cancel in the drawer
- **WHEN** the user chooses Cancel in the drawer instead
- **THEN** the editor shows the library without points, says that it needs at least one, and Add points, Browse server opens the drawer again

#### Scenario: Old link
- **WHEN** a user opens `#/ot-connectors/namespace/4711`
- **THEN** the OT connectors page shows

### Requirement: How a parameter's fields combine
The Parameter card SHALL show where the point's value is published, as contract §5.2 derives it:
`<set>.<key>` for each set, or the fragment alone. Each field SHALL say what it is for: Set the
parameter set on the device, Group a part of the set's name, Key the name in the set, and Fragment
that it replaces set and key. A field that another one leaves out SHALL say so instead: a fragment
leaves out set, group and key, a key `<set>.<key>` names the set, and a set leaves out the group.

#### Scenario: The default name
- **WHEN** a user opens the writable point `plc_running` of an OPC UA device without a type
- **THEN** the Parameter card says it is published as `opcua_control_parameters.plc_running`, and Set says it is the parameter set on the device

#### Scenario: A set leaves out the group
- **WHEN** a user types `pump` into Set of a point whose group is `setup`
- **THEN** the card says it is published as `pump.plc_running`, and Group says it is not used with a set

#### Scenario: A fragment instead of set and key
- **WHEN** a user types `pump_speed` into Fragment
- **THEN** the card says it is published as `pump_speed`, and Set, Group and Key say they are not used with a fragment

## MODIFIED Requirements

### Requirement: Creating a file for a gateway
When the editor page is opened for a gateway, with the gateway's id in its URL as Create library
opens it for a scan of that gateway, it SHALL know that gateway. Save SHALL then open the send
dialog for the saved entry and that gateway, which registers the file if needed and sends it, and
the editor SHALL return to the gateway's OT connectors tab when the dialog closes. Cancel SHALL
return to that tab, or to the OT connectors page when Create library was chosen there. When the URL
names a file, the editor SHALL fix the file name, and for a library its protocol, to that file's.
The editor SHALL ignore a gateway id, file name or protocol that is not valid. It SHALL not prefill
the device type.

#### Scenario: New file for a gateway
- **WHEN** the editor is opened for `gw-1`, and a user saves the connector file `line-4` and sends it in the dialog that opens
- **THEN** the repository holds an entry of type `tedge-dot-line-4`, `gw-1` gets a `c8y_DownloadConfigFile` operation for it, and the user is on the tab of `gw-1`

#### Scenario: Cancel for a gateway
- **WHEN** a user opens the editor for `gw-1` and chooses Cancel
- **THEN** the user is on the tab of `gw-1` and nothing is saved

#### Scenario: Cancel after Create library
- **WHEN** a user chooses Create library for a scan of `gw-1` in the Namespaces list of the OT connectors page, and Cancel in the drawer and in the editor
- **THEN** the user is on the OT connectors page

### Requirement: OT connectors device tab
Devices whose `c8y_SupportedConfigurations` contains `tedge-configuration-plugin` SHALL get an "OT
connectors" tab. Other devices SHALL not get it. The tab SHALL list the files the gateway manages,
its `tedge-dot-` types: connector files, then point libraries, each with its file name, protocol
and status. It SHALL open the selected file in an editor pane beside the list, the way Device
Management's Configuration tab shows a device's file, without a repository half. The tab SHALL
offer Add file and Reload. It SHALL not list the gateway's namespace files: Browse server lists and
scans them there. It SHALL work on this gateway only: sending a file to several gateways stays on
the OT connectors page, and the tab SHALL offer no action that deletes a file on the gateway. Remove
declaration, for a file that is Not on gateway, SHALL take out only its entry in
`tedge-configuration-plugin.toml`.

#### Scenario: Device without thin-edge.io
- **WHEN** a device's supported configurations do not contain `tedge-configuration-plugin`
- **THEN** the device has no "OT connectors" tab

#### Scenario: Gateway without connector files
- **WHEN** a thin-edge.io gateway supports no `tedge-dot-` type
- **THEN** the tab shows an empty list with Add file

#### Scenario: Files and pane
- **WHEN** a gateway supports `tedge-dot-opcua-pump` and `tedge-dot-points.modbus.energy-meter`, and a user selects `opcua-pump.toml`
- **THEN** the list shows `opcua-pump.toml` under Connector files and `energy-meter.toml` under Point libraries, and the pane shows `opcua-pump.toml` with the path `/etc/tedge/plugins/ot/opcua-pump.toml`

#### Scenario: Namespace files of the gateway
- **WHEN** scans of `gw-1` made namespace files of Pump01 and Mixer, and a user opens the tab of `gw-1`
- **THEN** the tab shows no Namespaces list, and Browse server for Pump01 offers both files

### Requirement: Editing a file on the tab
The pane SHALL show the selected file in the editor's form and TOML views, with the editor's checks
(see "Validation before saving") and the file name fixed. A change SHALL stay unsent until Install,
SHALL be marked in the list and the pane, and SHALL survive a reload in the same browser until it is
installed or discarded; Discard SHALL drop it, and with it the steps of an install that has ended;
the steps of one that still waits for the gateway SHALL stay. When the gateway's content is no
longer the one a change started from, the pane SHALL say so. A Changes view SHALL show the change
against the gateway's content, and its button SHALL carry the number of changes not installed yet.
Beside Install, the pane SHALL show the same number as a button of its own. A click on it, and not
the pointer over it, SHALL open a popover that lists them by device and point, each with what
changed in a few words, and that names the Changes view for the full diff. The number SHALL be the
same in both places and in the tab's list of files, and SHALL be the number of entries in the
popover: one for each device added or removed; in every other device, one for each point that
differs and one for the device's settings; and one for the settings of the file or library. A file
that isn't on the gateway yet, and content that differs in none of them, such as in a comment only,
or that cannot be read, SHALL be one entry. On a screen narrower than 360 pixels, where the view's
buttons have no room for it, the Changes button MAY leave the number to the button beside Install.
The popover SHALL not show a secret's value. For a point that overrides a library's, also with an
address of its own, it SHALL say what the override sets, such as Alarm off. The points the popover
lists SHALL be the ones the points table marks as changed, and the kinds it lists as added SHALL
carry New in the point's drawer, until they are installed or discarded. The points of an added
device or a new file SHALL carry neither, as the device or the file is the change. While problems of
a changed file keep Install disabled, the pane SHALL show their number beside Install, and a click
on it SHALL lead to them. A service name another file of the gateway uses SHALL be named above the
file's content, with the offer of "Checks against the gateway". The pane's menu SHALL offer Replace
with repository entry, Replace with uploaded file, Save to repository for users who can add
repository entries, and Download. Replace with repository entry SHALL open a dialog that lists the
repository entries of the file's type for the gateway's device type or none, newest first, with a
search by name, loading more as the list scrolls so that any number of entries works, and that shows
how a picked entry differs from the pane's content before Replace loads it. Loaded content SHALL be
a change like any other. The pane SHALL name where the content came from: the entry or uploaded file
a change was loaded from, or else the repository entry whose binary the gateway's
`c8y_Configuration_<type>` links to. Points added with Browse server SHALL be a change
to the file.

The page's address SHALL name the file the pane shows, so that a reload opens it again, without an
entry in the browser's history for each file. When the address changes to another file while the tab
is open, the tab SHALL open that file and close an open drawer; for a file the gateway doesn't have,
the address SHALL name the open file again. Check data SHALL open the measurements of the device the
form shows, and SHALL look for its child device only on the click. For a point library, for a file
of several devices without a form, such as one with a syntax error, and for a device Cumulocity
doesn't know, it SHALL open the gateway's child devices.

#### Scenario: Change kept over a reload
- **WHEN** a user changes Pump01's measurement `flow` to `flowRate` in the form and reloads the page
- **THEN** the list shows 1 change for `opcua-pump.toml`, and the form still holds `flowRate`

#### Scenario: Changes view
- **WHEN** the Changes view is open for that change
- **THEN** it shows the line with `flow` as removed and the line with `flowRate` as added

#### Scenario: List of changes
- **WHEN** `bearingTemperature` of Pump01 got the alarm `bearingHot`, above 80 with hysteresis 2 and severity Major, and a user clicks 1 change beside Install
- **THEN** a popover lists Pump01 · bearingTemperature with the alarm `bearingHot` as added, its condition and its severity, and says that the full diff is under Changes, whose button shows 1

#### Scenario: Why Install is disabled
- **WHEN** a user gives one of the 22 points of Line1 a data type that doesn't exist in the TOML view and opens the form
- **THEN** 1 problem stands beside the disabled Install, and a click on it shows the problem below the points

#### Scenario: Marks until Install
- **WHEN** a user switches an alarm on for `bearingTemperature`, applies it, and opens the point again before and after Install
- **THEN** before Install, the point's row is marked and its Alarm card carries New, and after Install neither is

#### Scenario: Added device
- **WHEN** a user adds Pump02 with 12 points to `opcua-pump.toml`, which has Pump01
- **THEN** the pane shows 1 change, Pump02 with its address and 12 points, and none of Pump02's rows is marked

#### Scenario: Pointer over the counter
- **WHEN** a user moves the pointer over 1 change without a click
- **THEN** no popover opens

#### Scenario: One point in two places of the file
- **WHEN** a user changes the unit and the alarm of `bearingTemperature`, whose lines are apart in the file, and nothing else
- **THEN** the pane and the list show 1 change, and the popover has one entry, Pump01 · bearingTemperature, with both

#### Scenario: Comment only
- **WHEN** a user changes only a comment in the TOML view
- **THEN** the pane shows 1 change, and the popover says that only comments or the layout differ

#### Scenario: Password
- **WHEN** a user changes Pump01's password in Device settings
- **THEN** the popover lists Pump01's settings with the password as changed, without the old or the new value

#### Scenario: Replace with repository entry
- **WHEN** a user chooses Replace with repository entry and picks the entry "Press controller, hall 2"
- **THEN** the dialog shows how the entry differs from the pane's content, Replace puts it in the editor as an unsent change, and the gateway gets no operation

#### Scenario: Many repository entries
- **WHEN** the repository holds 100 entries of `tedge-dot-modbus-press` and a user types "hall 2" in the dialog's search
- **THEN** the dialog lists only the entries whose name contains "hall 2", newest first

#### Scenario: Replace with uploaded file after an entry
- **WHEN** a user replaces the file with the entry "Press controller, hall 2", then chooses Replace with uploaded file and picks `press.toml`
- **THEN** the editor holds `press.toml`'s content as an unsent change, the pane says "From uploaded file press.toml", and Install uploads the file

#### Scenario: Source of the file
- **WHEN** `c8y_Configuration_tedge-dot-modbus-press` links to the binary of the entry "Press controller, hall 2"
- **THEN** the pane says "From entry Press controller, hall 2"

#### Scenario: Reload after another file
- **WHEN** a user opens the tab with `opcua-pump.toml` in its address, selects `modbus-press.toml` and reloads the page
- **THEN** the pane shows `modbus-press.toml`, and one step back in the browser leaves the tab

#### Scenario: Check data
- **WHEN** the form of `opcua-pump.toml` shows Pump02 and a user chooses Check data
- **THEN** the measurements of Pump02's child device open

#### Scenario: Check data of an unknown device
- **WHEN** the form shows Pump03, which Cumulocity doesn't know yet, and a user chooses Check data
- **THEN** the list of the gateway's child devices opens

#### Scenario: Points from a namespace scan
- **WHEN** a user adds points to Pump01 with Browse server in the pane of `opcua-pump.toml`
- **THEN** the tab shows them in the editor and lists them as changes, and Install sends them

#### Scenario: Another file in the address
- **WHEN** the tab shows `opcua-pump.toml` with a point open in its drawer, and the address changes to `modbus-press.toml`, such as by a link
- **THEN** the drawer closes, and the pane shows `modbus-press.toml`

### Requirement: Point drawer
A click on a point's row, or Edit in it, SHALL open the point in a bottom drawer, on a screen of any
width, as "Drawers in the editor" describes. The drawer SHALL work on a copy of the point, with
Cancel and Apply in its footer: a field SHALL change the copy, and Apply SHALL write the copy into
the file as one form edit. Its header SHALL show the point's id, its device and its address in
short, with arrows to the previous and the next point. The arrows SHALL follow the order of the
table, with the filter and search it had when the drawer opened. Going to another point SHALL first
write the changes to the shown one into the file, as Apply does; Cancel and Escape SHALL then drop
only what changed on the point shown.

The drawer SHALL have two columns: On the device, Data reporting and Advanced on the left, and In
Cumulocity on the right. On a screen narrower than 992 pixels, they SHALL be one column in that
order. On the device SHALL hold the point's id, its address fields, its data type, its unit and its
access. Changing the access between a value and a method SHALL take out of the copy what the other
kind can't have: for a method, the fields the contract refuses for `call_method`, the unit, the
measurement, alarm, event and parameter in `meta` and the address of a value; for a value, the
address of a method. Changing it back before Apply SHALL bring them back. The data type field SHALL
show the node's data type on the server, or the type of a structure's field, when Browse read it in
a namespace file. It belongs to the node: another node ID, also one typed by hand, SHALL not show
it. Advanced SHALL hold the name, the description, the scaling, the value map, whether the point is
enabled, the protocol's rarer keys and "Also set, kept as is". An inherited point's drawer SHALL be
read-only, as "Library references" describes.

For OPC UA, Browse, next to the node ID, SHALL show a namespace file as a tree in the drawer, in
place of the point's sections: the newest one of the device's endpoint, or in a point library on a
gateway's tab, the newest one of the first device there that uses the library and has one, unsent
changes included. Without such a file it SHALL say so and show the newest of the protocol. The user
SHALL be able to pick another namespace file, whichever gateway scanned it or whether it was
uploaded. A scan another gateway made SHALL not count as one of the device. Use node SHALL set the
address picked in the tree in the copy, with the node's data type and, when the point has no unit,
its unit. A unit that equals the one of the node the point had SHALL go with that node, and another
unit SHALL stay. Back SHALL return to the point without a change. When a namespace file can't be
read, Browse SHALL say why and SHALL still offer the others.

A click on a node that gives one point SHALL pick it. A node that gives several points, such as a
structure, SHALL open like a folder and list its fields, and a click on a field SHALL pick that
field. On any other node with nodes below it, such as a folder, a click SHALL open or close the
node. The tree SHALL mark the node or field the point has now. Only what fits the point's access in
force SHALL be picked: methods for a `call_method` point, and variables and fields for any other
point, also one without an access. A node that doesn't fit SHALL be grayed out and say why. A search
SHALL also find a field by its name, and SHALL leave all fields of a structure it finds by the
structure's own name in reach. A search that hides what is picked SHALL unpick it.

Add point SHALL open the drawer on a new point, without arrows. Apply SHALL add the point at the end
of the device's own, and Cancel SHALL leave the file as it was.

A scan from Browse SHALL be offered as "Scanning where nodes are picked" describes. While no device
is selected in the dialog, such as for a library that several devices use, Scan SHALL stay disabled.

#### Scenario: Open a point
- **WHEN** a user clicks the row of `bearingTemperature` of Pump01
- **THEN** a bottom drawer shows `bearingTemperature`, with Pump01 and the point's address below it, and the file is unchanged

#### Scenario: Two fields, one edit
- **WHEN** a user changes the unit and the data type of `flow` and chooses Apply
- **THEN** the TOML holds neither before Apply, and both after it

#### Scenario: Cancel
- **WHEN** a user changes the unit of `flow` and chooses Cancel
- **THEN** the file is unchanged

#### Scenario: Next point
- **WHEN** the table shows the 3 points of the filter Alarm, and a user opens the first and chooses Next point
- **THEN** the drawer shows the second of these 3 points

#### Scenario: Next point with changes
- **WHEN** a user changes the unit of `flow`, chooses Next point and then Cancel
- **THEN** the TOML holds the new unit of `flow`, and the next point is unchanged

#### Scenario: Drawer on a phone
- **WHEN** a user opens `bearingTemperature` on a phone
- **THEN** the drawer shows On the device, Data reporting, Advanced and In Cumulocity below each other, with Cancel and Apply at the bottom of the screen

#### Scenario: New point dropped
- **WHEN** a user chooses Add point, enters an id and chooses Cancel
- **THEN** the file holds no new point

#### Scenario: Browse for a node
- **WHEN** a user chooses Browse on a point of Pump01, whose namespace file holds the node `ns=2;s=Pump01.Flow` of type `Double`, picks that node and chooses Use node
- **THEN** the drawer shows the point again, with `ns=2;s=Pump01.Flow` as its address and `Double` next to the data type, and Apply writes it

#### Scenario: Browse in a point library
- **WHEN** a user opens the library `pump-v2` on a gateway where Pump01 uses it and Mixer doesn't, with a newer namespace file of Mixer's server than of Pump01's, and chooses Browse on a point
- **THEN** the tree shows the namespace file of Pump01's server, and the list offers the one of Mixer's

#### Scenario: Click on a folder
- **WHEN** a user clicks the folder `Pump01` in the tree
- **THEN** the folder opens, no node is picked, and Use node stays disabled

#### Scenario: Method for a point that reads a value
- **WHEN** a user chooses Browse on `pump_running`, a `bool` point without an access, and opens the folder `Machine`, which holds the method `Fail`
- **THEN** `Fail` is grayed out and says that it needs the access `call_method`, and a click on it picks nothing

#### Scenario: Browse for a method point
- **WHEN** a user chooses Browse on a point with the access `call_method` and opens the folder `Machine`
- **THEN** its methods can be picked, and its variables are grayed out and say why

#### Scenario: Open a structure
- **WHEN** a user chooses Browse on `speed`, which reads the field `Speed` of the structure `Pump`, and clicks `Pump`
- **THEN** `Pump` opens and lists its fields, with `Speed` marked as the current one, and Use node stays disabled

#### Scenario: Pick another field
- **WHEN** the user then clicks the field `Running` and chooses Use node
- **THEN** the drawer shows `speed` with the field `Running` and the data type `bool`

#### Scenario: No namespace file
- **WHEN** a user chooses Browse on a point of a device without a namespace file
- **THEN** the drawer says so and offers to scan the device or upload a namespace file

#### Scenario: Scan from Browse
- **WHEN** a user chooses Browse on a point of Pump01, the second device of `line6.toml`, and then Scan the device
- **THEN** the dialog starts with Pump01

#### Scenario: Scan for a device the gateway doesn't have
- **WHEN** a user chooses Browse on a point of Pump02, which was added but not installed
- **THEN** Browse says to install Pump02 first, and offers no scan

#### Scenario: Another node with another unit
- **WHEN** a point reads `Temperature`, whose unit in the namespace file is °C, has the unit °C, and gets the node `Count`, which has no unit, with Browse
- **THEN** the point has no unit

#### Scenario: Unit of the user's own
- **WHEN** the same point has the unit K, which the user entered, and gets the node `Count`
- **THEN** the unit stays K

#### Scenario: From a value to a method and back
- **WHEN** a user changes the access of `flow` from `read` to `call_method` and then, before Apply, back to `read`
- **THEN** the node ID, the data type and the interval are gone in between and there again at the end

#### Scenario: Method after Apply
- **WHEN** a user changes the access of `flow` to `call_method`, picks a method with Browse and chooses Apply
- **THEN** the point holds no data type, interval or node ID, and the editor reports no problem for it

### Requirement: Adding points to a device
Add points SHALL offer, besides Add point, the sources Add device has for the protocol, with the
same names: Browse server for OPC UA, Library, and Paste a list for the protocols "Point lists" has
an address for. In a library's form it SHALL not offer Library, as a library holds points and
references no other library. What a source adds SHALL be one form edit, and SHALL change nothing on
the gateway and in the repository.
- **Browse server** SHALL open a bottom drawer with the nodes of a namespace file, for the device or
  the library, as "Browse server in a drawer" describes.
- **Library** SHALL open a bottom drawer that offers the libraries of the protocol the device
  doesn't reference yet, and SHALL show the picked one's points before the user adds it. It SHALL
  mark the points whose id the device already has, saying that the device's own point overrides it,
  or that it changes the point of a library referenced before. Add SHALL add the library at the end
  of the device's `points_from`. When the device references every library of the protocol, the
  drawer SHALL say so.
- **Paste a list** SHALL open a bottom drawer with the field and the preview "Point lists"
  describes. A row whose id the device already has, of its own or from a library, SHALL be marked
  and left out; in a library's form, a row whose id the library has.

Add SHALL be disabled until there is something to add. After it, the table SHALL show the first
point added and put the focus on it. Closing a drawer with a picked library, a pasted list or
ticked nodes SHALL ask first, as "Drawers in the editor" describes.

#### Scenario: Library for a device
- **WHEN** a user chooses Add points, Library and `pump-v2` for Pump01, which references no library
- **THEN** the drawer shows the points of `pump-v2`, and Add writes `points_from = ["pump-v2"]` as one edit, with nothing sent to the gateway

#### Scenario: No library picked
- **WHEN** a user chooses Add points and Library and picks none
- **THEN** the field says Required, and Add is disabled

#### Scenario: List with points the device has
- **WHEN** a user pastes a list with `flow` and `pressure` for Pump01, which has `flow`
- **THEN** the row of `flow` says that the device already has it, 1 row is left out, and Add adds `pressure` only

#### Scenario: Library with a point the device has
- **WHEN** a user picks `pump-v2`, which has `flow`, for Pump01, which has a `flow` of its own
- **THEN** the drawer says at `flow` that the device's own point overrides it

#### Scenario: Points for a library
- **WHEN** a user chooses Add points in the form of the library `pump-v2`
- **THEN** the menu offers Add point, Browse server and Paste a list, and not Library

### Requirement: Adding a device
Add device SHALL open a bottom drawer with three steps, Connect, Points and Review, with Back and
Next in its footer. Next SHALL be disabled until the step's required fields are set, as the user
types, and each of these that is empty SHALL say Required. The device SHALL go into the open file,
with that file's protocol, on the OT connectors tab as under Management. Connect SHALL ask for the
device's name, unique in the file, and its connection, as Device settings ask for it, for every
protocol, and SHALL name the protocol as text at the connection. For a file without a protocol,
Connect SHALL send the user to Connector settings to choose it, and for one the editor has no fields
for it SHALL say so, both in place of the fields, and Next SHALL stay disabled. Points SHALL be as
"Points for a new device" describes, and SHALL be optional for every protocol and source, as points
can be added to the device later. Only a problem SHALL keep Next disabled there: a point id that is
empty or used twice, a pasted list without a row that can be read, or a library name that is
missing, not valid or taken. Review SHALL show the device's connection, its points with what each
becomes in Cumulocity, or that it has none yet and how they are added later, how many of its alarms
need a value, how many rows of a pasted list were left out, and the file. Each step SHALL open at
its top. A choice the drawer shows as made, such as the transport TCP of a Modbus device, SHALL be
written also when the user didn't touch it. The device SHALL get the namespace table of a namespace
file only with points from that file. Add SHALL write the device at the end of the file as one form
edit and show it in the form. Nothing SHALL change on the gateway until Install, and nothing in the
repository until Save, except Save as library.

#### Scenario: Second pump
- **WHEN** a user adds `Pump02` to `opcua-pump.toml` with an endpoint and the library `pump-v2`, and chooses Add
- **THEN** the file holds a section for `Pump02` with `points_from = ["pump-v2"]`, the form shows Pump02's tab with its points, the file shows 1 change, and the gateway gets no operation

#### Scenario: Name taken
- **WHEN** a user enters the name `Pump01` for a device in a file that has `Pump01`
- **THEN** the field says that the file has a device of that name, and Next stays disabled

#### Scenario: Device without points
- **WHEN** a user adds the AVEVA PI device `Historian`, for which there is no point library and no list, and goes through Points without a choice
- **THEN** Review shows None yet as its points, and Add writes the device, whose points the user adds in the form

#### Scenario: Server that was never scanned
- **WHEN** a user adds the OPC UA device `Pump02`, for whose endpoint there is no namespace file, on a gateway's tab and chooses Next in Points without ticking a node
- **THEN** Review shows None yet and says to scan the server after Install, and after Install the gateway can scan Pump02's server, whose nodes Add points, Browse server then offers

#### Scenario: Modbus device over TCP
- **WHEN** a user adds a Modbus device and enters only its name and host
- **THEN** the file holds `transport = "tcp"` and the host, and the editor's checks find no problem

#### Scenario: Edit after Add device
- **WHEN** a user adds `Pump02` to `opcua-pump.toml`, then shows `Pump01` and changes one of its points
- **THEN** the form stays on `Pump01`

#### Scenario: Protocol of the file
- **WHEN** a user opens Add device in `opcua-pump.toml`, on a gateway's tab that has Modbus files as well
- **THEN** Connect shows OPC UA at the connection and no choice of a protocol or a file, and Add puts the device into `opcua-pump.toml`

#### Scenario: File without a protocol
- **WHEN** a user opens Add device in a file whose `[connector]` has no `protocol`
- **THEN** Connect says No protocol and to choose it in Connector settings, asks for no connection,
  and Next stays disabled

#### Scenario: Namespace file of another server
- **WHEN** a user adds an OPC UA device whose endpoint no namespace file has, looks at another server's file in Points and goes on without a tick
- **THEN** the device has its name and its endpoint, and no `namespaces`

### Requirement: Values of a former choice
What the plugin keeps for a file, a device, a gateway or a target SHALL end with it, so that nothing
the user typed, picked or read for one is used for the next:
- **Another file, device or gateway starts over.** For another file, the table's search, kind filter
  and page, the device filter and Show passwords SHALL start as for a file opened first, and nothing
  SHALL be announced for it. The lists and errors read for the former choice SHALL go at once, and
  while the next ones load, the dialog or drawer SHALL say so. What a user ticked in one namespace
  file SHALL not be ticked in another one picked from the list. A name the user typed in Add file
  and the scope in the scan dialog SHALL stay, as they show and belong to neither.
- **A place in a list ends with the list.** What belongs to a row by its position, such as the
  selection in the points table, SHALL end when the file's text is replaced from outside the form:
  by Discard, Sync from gateway, Open in editor, another content, or a newer file from the gateway.
  The form's own edits SHALL keep it.
- **A pick that shows no more is none.** When a search takes the picked gateway, group or repository
  entry out of its list, the pick SHALL be dropped, and the button that uses it SHALL be disabled. A
  search that fails SHALL empty the list and say why. In Replace with repository entry, the pick MAY
  stay, as the dialog names it and shows its changes.
- **A late answer never replaces a later choice.** An answer that comes after the user chose
  something else SHALL change nothing.

Before a group send, the dialog SHALL name the group it checked, and SHALL send to that one. An
error from Cumulocity SHALL show the server's message, or else its HTTP status.

#### Scenario: Gateway out of sight
- **WHEN** a user picks `gw-1` in Send to a gateway and then searches for `demo`, which `gw-1` doesn't match
- **THEN** no gateway is picked, and Send is disabled until the user picks one from the list

#### Scenario: Search that fails
- **WHEN** the user then searches again, and Cumulocity answers with an error
- **THEN** the list is empty, the dialog shows the server's message, and Send is disabled

#### Scenario: Selection after Discard
- **WHEN** a user deletes `bearingTemperature`, selects `flow` and chooses Discard
- **THEN** no point is selected, and the bar is gone

#### Scenario: Show passwords and another file
- **WHEN** a user switches on Show passwords in `filler.toml` and opens `press.toml`, which holds a password
- **THEN** the password of `press.toml` is blurred, and so is the one of `filler.toml` when the user returns

#### Scenario: Another target
- **WHEN** a user ticks `Setpoint` in Browse server for Line1 of `line.toml`, chooses Cancel and opens Browse server for Line2
- **THEN** only the nodes that Line2 reads are ticked, and the table is empty

#### Scenario: Own tick and another target
- **WHEN** a user ticks `Setpoint` in the namespace file of Line1 and picks the one of Line2 from the list
- **THEN** the tree shows the nodes of Line2, and nothing the user ticked is left

#### Scenario: Group changed during its check
- **WHEN** a user picks the group Hall 1, chooses Next, and picks Hall 2 while the check runs
- **THEN** the dialog stays on the choice of the group, and after Next it checks, names and sends to Hall 2

#### Scenario: Slow namespace file
- **WHEN** a user picks the namespace file of Line1, which takes five seconds, and after one second the one of Line2
- **THEN** the tree shows the nodes of Line2, also after the answer for Line1

#### Scenario: Failed namespace file
- **WHEN** a user picks a namespace file in Browse that can't be read
- **THEN** Browse shows the reason below the choice of the file, and the error goes when the user picks another one

#### Scenario: Second upload
- **WHEN** a user uploads `press-a.toml` in Add file and then `mixer-b.toml`, without typing a name
- **THEN** the name is `mixer-b`, and Create uses the content of `mixer-b.toml`

#### Scenario: Another start after an upload
- **WHEN** the user then picks Repository entry and after that Upload a file again
- **THEN** the file and the name are empty, and Create is disabled

#### Scenario: Another gateway to scan
- **WHEN** a user picks `gw-2` in the scan dialog after `gw-1`
- **THEN** the devices of `gw-1` are gone at once, and Scan stays disabled until those of `gw-2` are there

#### Scenario: Filters and another file
- **WHEN** a user searches for `temp` on the second page of `line6.toml` and opens `line7.toml`
- **THEN** the table shows the first page of all points of `line7.toml`, with an empty search

### Requirement: Editor by keyboard and screen reader
The OT connectors tab and the editor SHALL work with the keyboard alone and SHALL name what they
show to a screen reader. Each file in the tab's list SHALL be a tab stop that Enter or Space opens.
The device tabs SHALL be one tab stop, and the arrow keys, Home and End SHALL select another tab.

The Tab key SHALL lead from the kind filters and Add points to the search and then the points. While
the bar of a selection covers the header, it SHALL lead from Add points to the bar instead, and a
screen reader SHALL not find what the bar covers. When the bar goes away under the focus, the focus
SHALL go to the points. The search SHALL be named Search points, and after a search or another
filter, a screen reader SHALL hear how many points show.

The points SHALL be a tab stop named Points, with one row as the current one: the row of the point
opened last, or the first. The up and down arrow keys SHALL make the previous or next row the
current one without opening it, and Enter SHALL open its point. The table SHALL mark the current row
while the points have the focus, and a screen reader SHALL hear the point's id and place, such as
"status, 2 / 24". Each row's checkbox, Edit and Delete SHALL be named after its point. In a
table of new points, each field and Remove SHALL be named after its point. A namespace file's tree
SHALL work as "Namespace tree" describes, and every field, filter and upload SHALL have a name.

In a point's drawer, the arrows SHALL be buttons named Previous point and Next point. After either,
the focus SHALL stay on the button, also at the first and the last point, and a screen reader SHALL
hear the new point's id and place. The up and down arrow keys SHALL stay with the fields. Closing
the drawer SHALL put the focus back where the point was opened, on the points or on a row's Edit,
at the row of the point the drawer showed last; when that row is gone, on the points.

The number of changes beside Install SHALL be a button that says whether its list is open. Escape
SHALL close the list and put the focus back on the button. An icon that marks a problem SHALL be
read as Has problems, and the All filter SHALL be named All when it shows only its count. Text in
the editor SHALL have a contrast of at least 4.5:1: warning and success text SHALL use the Codex's
dark variants. An alarm's severity SHALL be an icon with a contrast of at least 3:1, of its area or
its outline, and a word for a screen reader.

#### Scenario: Open a point by keyboard
- **WHEN** a user tabs from the search to the points of Pump01, presses the down arrow and then Enter
- **THEN** a screen reader hears "status, 2 / 24", and the drawer of `status` opens with the focus on its first field

#### Scenario: Through the points and back
- **WHEN** a user opens `status` with Enter on the points, chooses Next point twice and presses Escape
- **THEN** a screen reader hears each point's id and place, and after Escape the focus is on the points, with the row of the fourth point as the current one

#### Scenario: Edit by keyboard
- **WHEN** a user tabs to Edit in the row of `status`, presses Enter and then Escape
- **THEN** the focus is back on Edit in the row of `status`

#### Scenario: Selection by keyboard
- **WHEN** a user selects two points with the Space key, goes back with Shift and Tab to Cancel in the bar and presses Enter
- **THEN** the search, which the bar covered, never had the focus, and after Cancel the focus is on the points

#### Scenario: List of changes by keyboard
- **WHEN** a user presses Enter on 2 changes beside Install and then Escape
- **THEN** the list opens and closes, and the focus is on 2 changes

#### Scenario: Drawer by keyboard
- **WHEN** a user presses Enter on Connector settings and then Escape
- **THEN** the focus is on Protocol while the drawer is open, and on Connector settings after it closes

#### Scenario: Severity on a tag
- **WHEN** the In Cumulocity column shows the alarm `pumpCommandFailed` with severity major
- **THEN** Cumulocity's orange icon for major has an outline with a contrast of at least 3:1, and a screen reader reads Major after the alarm's type

### Requirement: Namespaces list
The OT connectors page SHALL list, in a third list, the `tedge-dot-namespace` binaries with their
device, protocol, server endpoint, gateway, node count, whether the scan was truncated, and scan
time.
It SHALL offer *Create library*, *Download* and *Delete*.

#### Scenario: Page with namespace files
- **WHEN** Cumulocity holds a namespace file of `plc-7` with 1200 nodes
- **THEN** the Namespaces list shows a row with `plc-7`, the protocol OPC UA, its endpoint, `1200` and the scan time

#### Scenario: Download
- **WHEN** a user downloads a namespace file
- **THEN** the browser saves the binary unchanged, as a `.json.gz` file

### Requirement: Scan from the plugin
The Namespaces list SHALL offer *Scan address space* for gateways that announce
`c8y_ScanAddressSpace`; on a gateway's tab, Browse and Browse server scan instead. The dialog SHALL
ask for the gateway, one of its OPC UA child devices, and the scope (root, depth, include and
exclude patterns, node classes, child limit), send the operation, show its progress, and show the
new namespace file in the list when the operation succeeds, or show its failure reason.

#### Scenario: Successful scan
- **WHEN** a user scans `plc-7` with the include pattern `Objects/Factory/**`
- **THEN** a `c8y_ScanAddressSpace` operation with `device = "plc-7"` and that pattern goes to `plc-7`'s gateway, and when it succeeds the new namespace file appears in the list

#### Scenario: Gateway without the operation
- **WHEN** a gateway does not announce `c8y_ScanAddressSpace`
- **THEN** the dialog does not list it, and Browse server on its tab says that it can't scan

### Requirement: Scanning a device that has a namespace file
When the user picks a device that already has a namespace file from that gateway, the scan dialog
SHALL say so, with the file's scan time and size, say that a successful scan replaces it and a
failed one keeps it, offer to open the existing file instead, and label the button *Scan again*.
Open it instead, and the dialog's button after a scan, SHALL lead on from where the dialog was
opened: in Browse and Browse server to the file's nodes, and in the Namespaces list to Create
library.

#### Scenario: Device already scanned
- **WHEN** a user picks `plc-7` on `gw-1`, which has a namespace file of `plc-7` from 2026-11-27
- **THEN** the dialog says that `plc-7` already has a namespace file from that gateway, scanned 2026-11-27, that scanning again replaces it once the new scan succeeds, offers to open it instead, and labels the button *Scan again*

#### Scenario: Scan from Browse server
- **WHEN** a user scans `plc-7` from Browse server, and the scan succeeds while the dialog is open
- **THEN** the dialog's button leads to the nodes of the new file in the drawer

### Requirement: Namespace tree
Browse, Browse server and Add device SHALL show a namespace file's nodes as the same tree. It SHALL
open at `Objects`, expand on demand and stay responsive with 200 000 nodes, drawing only the rows in
view. It SHALL search by name and browse path, and where nodes are ticked, With points only SHALL
hide the nodes that give none. When no node matches, it SHALL say No node matches. Truncated
branches and nodes without a proposed point SHALL be marked, with the reason. Below the rows, it
SHALL show the current node's browse path, description, data type and unit, its value when the scan
read it, and why it gives no point when it gives none.

The tree SHALL be one tab stop with one row as the current one, which it marks and scrolls into
view. The up and down arrow keys, Home and End SHALL make another row the current one, the right
arrow key SHALL open a row or go to the first one in it, and the left arrow key SHALL close it or go
to the one above. Space SHALL tick the current node, and Enter SHALL pick it in Browse. A screen
reader SHALL hear the node's name, level and place, and whether it is open and ticked. The focus
SHALL stay in the tree while it scrolls.

#### Scenario: Search
- **WHEN** a user searches for `temp` in a file with 200 000 nodes
- **THEN** the tree shows the matching nodes with their ancestors expanded, and the page stays responsive

#### Scenario: Node without points
- **WHEN** the current node is an array variable
- **THEN** the tree shows that it gives no point and why, and it cannot be ticked

#### Scenario: Tick a node by keyboard
- **WHEN** a user tabs to the tree in Browse server, goes to the folder `Plc`, presses the right arrow key twice and then Space
- **THEN** `Plc` is open, its first node is ticked and in the table, and the focus is still in the tree

#### Scenario: Through a long list
- **WHEN** a user holds the down arrow key in a folder with 5 000 nodes
- **THEN** the current row stays in view, and the next key press goes on from it

### Requirement: Selecting nodes
Users SHALL tick a node to take its proposed points, or an object to take the proposed points of the
variables below it. A method SHALL be taken only when it is ticked itself, or when an object has
nothing but methods below it. The server's own diagnostics, the OPC UA object `Server` (`i=2253`)
and what is below it, SHALL be taken only with a tick on that object or below it, and the tree SHALL
mark the object as Diagnostics. A tick SHALL leave out what the device reads already. The number of
points taken SHALL show at all times, in the drawer's footer: on Add, such as Add 300 points, and on
the Points step of Add device next to Next.

#### Scenario: Check a subtree
- **WHEN** a user ticks the object `Line1`, which has 12 variables with proposed points below it
- **THEN** 12 points are taken

#### Scenario: Methods below an object
- **WHEN** a user ticks the object `Pump01`, which has 20 variables and 3 methods with proposed points below it
- **THEN** the 20 variable points are taken and the 3 methods are not

#### Scenario: Method checked itself
- **WHEN** a user ticks the method `resetFilter`
- **THEN** its `call_method` point is taken

#### Scenario: Diagnostics of the server
- **WHEN** a user ticks `Objects`, which holds `Plc` with 25 variables and `Server` with 161
- **THEN** the 25 points of `Plc` are taken, and none of `Server`

#### Scenario: Folder named Server
- **WHEN** a user ticks `Plc`, in which a folder of the machine is named `Server` and has the node ID `ns=2;s=Server`
- **THEN** its points are taken with the others

### Requirement: Same protocol only
Browse and Browse server SHALL offer only namespace files of the open file's protocol. Create
library SHALL write a library of the namespace file's protocol. A namespace file without a protocol
in its metadata SHALL count as OPC UA.

#### Scenario: Libraries of another protocol
- **WHEN** Cumulocity holds OPC UA scans, and a user opens Add points in the form of the Modbus library `acme-meter`
- **THEN** the menu doesn't offer Browse server

#### Scenario: Scans of another protocol
- **WHEN** a device `plc-7` has an OPC UA scan and a CANopen scan, and a user opens Browse server for `plc-7` in an OPC UA connector file
- **THEN** the drawer offers only the OPC UA scan

## REMOVED Requirements

### Requirement: Way back from Create from namespace
**Reason**: The page goes away. Browse server is a drawer over the open file, so there is no way
back to keep.

**Migration**: "Browse server in a drawer" and "Drawers in the editor" say what Cancel and Escape
do, "New library from a namespace file" where Cancel leads after Create library, and "Namespace
tree" what a search without a hit shows.

### Requirement: Configuring points
**Reason**: A point from a namespace file is set up like any other: what it becomes in the table,
the rest in its drawer.

**Migration**: "Points from a namespace file" covers the ID and In Cumulocity, "Point drawer" and
"Data reporting of a point" the rest, and "Device settings" the intervals and measurement names for
all points of a device. Changing several points at once is left to a later change of the points
table.

### Requirement: Result of the picker
**Reason**: The points go into the open file, so there is no target to choose.

**Migration**: Open the library or the connector file and choose Add points, Browse server; for a
new library, Create library in the Namespaces list.

### Requirement: Editing an existing target
**Reason**: Browse server only adds points.

**Migration**: Points are changed in their drawer and deleted in the points table. "Browse server in
a drawer" marks the nodes the device reads already.

### Requirement: Points from the editor
**Reason**: Browse server opens over the editor instead of a page.

**Migration**: "Browse server in a drawer", "Choosing a namespace file" and "Scanning where nodes
are picked" replace it.

### Requirement: Back to the editor
**Reason**: The editor is not left any more.

**Migration**: Add writes the points into the open file, with its unsaved changes.

### Requirement: Target from the scan
**Reason**: There is no target to preselect.

**Migration**: Open the device in its file, or choose Create library at the scan.
