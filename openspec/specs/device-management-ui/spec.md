# device-management-ui Specification

## Purpose

Defines the Device Management plugin that keeps connector files in the configuration repository,
checks and edits them in one place, registers them on gateways and installs them, without changes
on the gateways.

## Requirements

### Requirement: OT connectors page
The plugin SHALL add "OT connectors" to the Management menu, after "Configuration repository". The
page SHALL list, as connector files, the configuration repository entries whose configuration type
starts with `tedge-dot-` but not with `tedge-dot-points.`, and no other entries. Each row SHALL
show the entry's name, description, file name (the type without the prefix), device type and last
update.

#### Scenario: Mixed repository
- **WHEN** the repository holds entries of the types `tedge-dot-opcua-pump`, `tedge.toml` and `mosquitto.conf`
- **THEN** the page lists only the `tedge-dot-opcua-pump` entry

### Requirement: Create and edit entries
Users SHALL be able to add an entry with a name, a description, a file name, an optional device
type and content, and to edit an entry's content in a code editor with TOML highlighting or in a
form. The file
name SHALL match `[A-Za-z0-9][A-Za-z0-9._-]*` and SHALL NOT start with `points.`, which point
libraries use. A saved entry SHALL have the configuration type `tedge-dot-<file name>` and point to
an uploaded binary with the content.

#### Scenario: New entry
- **WHEN** a user adds the file name `line-3` with valid content
- **THEN** the repository holds an entry of type `tedge-dot-line-3` whose binary is that content

#### Scenario: Invalid file name
- **WHEN** a user enters the file name `../tedge`
- **THEN** the form refuses it and nothing is saved

### Requirement: Form view
The editor SHALL offer a form view and a TOML view of the same content. The form view of a connector
file SHALL show the file's devices and, for the selected device, a table of its points, each of
which opens in a bottom drawer, as "Devices in the editor", "Points table" and "Point drawer"
describe. Connector settings and Device settings SHALL hold the rest of the file, in bottom drawers
too, as "Drawers in the editor" describes. Between them, the form SHALL cover the keys of the docs
site's config builder: `[connector]` with `report`, `measurement` and `grouping`, `[mqtt]`,
`[connection]`, and each `[[device]]` with its settings, `protocol_address` and points, with the
builder's help text for each field. It SHALL show a schema error at the field it concerns, and SHALL
mark where that field is: the point's row, the device's tab or list entry, or the button that opens
the drawer. It SHALL add and remove devices and points, and SHALL switch the protocol in Connector
settings. Keys the form does not show SHALL be kept, and SHALL be listed read-only as "Also set,
kept as is" in the Advanced fold of the point, device or connector settings they belong to, or below
the fields of the protocol's table they stand in. A field SHALL write the type its key has in the
contract schema and the protocol's shapes: a list as an array, and the keys of a table in a table,
such as `auth` of AVEVA PI, as fields of their own. A form edit SHALL change only the text it
concerns, keeping the file's comments and layout, and Apply in a drawer SHALL be one such edit. A
key added to a table SHALL go below the table's last key, above the comments that stand before the
next table, so that a comment above a point stays with the point, and taking the key out again SHALL
give the file's text as it was. When an edit cannot be written that way, the editor SHALL ask before
it rewrites the whole file in the config builder's layout. Files SHALL open in the form unless the
form cannot read them. The form SHALL be the same on a gateway's OT connectors tab and in the editor
under Management, except for what needs a gateway: last values, device states and scans.

For OPC UA, a device's security SHALL be one choice of policy and mode together, in Device settings,
and the default for all devices one such choice in Connector settings: *Not set* first, then the
pairs both connector builds accept, with the deprecated policies last and marked. A pair the file
holds that is not in the list SHALL stay selectable. The hint SHALL say which policy and mode apply
when the choice is not set. Choosing a pair SHALL write both `security_policy` and `security_mode`,
and *Not set* SHALL remove both. An error about either key SHALL be shown at the security choice,
the policy's before the mode's. A deprecated pair needs `allow_deprecated_security`: Connector
settings and Add device SHALL show its switch below the choice while such a pair is chosen. Switched
on there, the key SHALL go when a pair that is not deprecated is chosen, and in Connector settings
SHALL come back with a deprecated one; a key the file had before SHALL stay, with its switch. Device
settings SHALL open Advanced, which holds the switch, while the key is missing.

#### Scenario: Editing a field
- **WHEN** a user changes a Modbus device's port to `5020` in Device settings and chooses Apply
- **THEN** the TOML view holds `port = 5020` in that device's `protocol_address`

#### Scenario: Error at its field
- **WHEN** a point's `datatype` is `"float33"`
- **THEN** the point's row is marked, and its drawer shows the schema's message under the data type

#### Scenario: File with comments
- **WHEN** a user changes a point's unit in its drawer on `opcua-pump.toml`, which has comment lines, and chooses Apply
- **THEN** only that point's `unit` line changes in the TOML, and every comment line is still there

#### Scenario: Comment above a point
- **WHEN** `# Flow meter at the outlet` stands directly above the first `[[device.point]]` of Pump01, and a user sets Pump01's poll interval in Device settings
- **THEN** the TOML holds `poll_interval` above that comment, and the comment still stands directly above its point

#### Scenario: Setting tried and taken back
- **WHEN** a divider comment, a blank line and a point's own comment stand below Line1's last key, and a user sets Line1's poll interval, applies it, clears it again and applies that
- **THEN** the TOML is the same as before, with both comments

#### Scenario: New point in a commented file
- **WHEN** a user adds a point to a device of a commented file
- **THEN** the TOML holds a new `[[device.point]]` table at the end of that device's section, and
  every comment line is still there

#### Scenario: Unknown key
- **WHEN** a point's `meta` holds `owner = "line 3"`, which no card covers, and the user switches its alarm on and chooses Apply
- **THEN** the written file still holds `owner = "line 3"` in the point's `meta`

#### Scenario: Syntax error
- **WHEN** the content has an unclosed string on line 12
- **THEN** the form view shows no form and names line 12

#### Scenario: Same editor under Management
- **WHEN** a user edits the repository entry of `opcua-pump.toml` under Management
- **THEN** the form shows the devices, the points table, the point drawer and the settings drawers as on the OT connectors tab, without the Last value column or device states

#### Scenario: Address without opening anything
- **WHEN** a user opens an OPC UA file whose device has `endpoint = "opc.tcp://192.168.0.20:4840/"`
- **THEN** the line above the device's points shows `opc.tcp://192.168.0.20:4840/` without any
  drawer or section being opened

#### Scenario: Security dropdowns
- **WHEN** a user opens the security of an OPC UA device in Device settings, or the default
  security in Connector settings
- **THEN** each is one dropdown whose choices are *Not set*, `None`, then `Basic256Sha256`, `Aes128_Sha256_RsaOaep` and
  `Aes256_Sha256_RsaPss` each with Sign and with Sign and encrypt, then `Basic128Rsa15` and
  `Basic256` with each mode, marked as deprecated, and the hint says which policy and mode apply
  when it is not set

#### Scenario: None sets the mode
- **WHEN** a device has `security_policy = "Basic256Sha256"` and `security_mode = "sign"`, and the user chooses `None`
- **THEN** the device holds `security_policy = "None"` and `security_mode = "none"`

#### Scenario: Deprecated policy opens the settings
- **WHEN** a user chooses `Basic256` with Sign for a device without `allow_deprecated_security`
- **THEN** Device settings show the error at the security choice and open their Advanced fold, with the switch that allows deprecated security

#### Scenario: Deprecated default for all devices
- **WHEN** a user chooses `Basic256` with Sign as the default security in Connector settings
- **THEN** the error shows at Default security with the switch Allow deprecated security below it, and switching it on writes `allow_deprecated_security = true` to `[connection]` and ends the problem

#### Scenario: Deprecated policy for a new device
- **WHEN** a user chooses `Basic256` with Sign in Add device
- **THEN** Connect shows the error and the switch, Next is disabled until the switch is on, and choosing a pair that is not deprecated takes the switch and its key away

#### Scenario: Deprecated default taken back
- **WHEN** a user chooses `Basic256` with Sign as the default security, switches Allow deprecated security on and then chooses `Basic256Sha256` with Sign
- **THEN** `allow_deprecated_security` is out of the file, and comes back when the user chooses `Basic256` again before Apply

### Requirement: Upload a connector file
The OT connectors page SHALL add an existing `.toml` file to the repository, one file per upload.
The file SHALL be checked with the checks the editor makes before saving, those on settings of
several levels included, and SHALL become an entry whose file name is the uploaded name without
`.toml`. A valid file SHALL be added with an optional device type. A file with a problem, or a file
name the connector directory cannot hold, SHALL NOT be added, and SHALL be openable in the editor as
a new entry. A warning SHALL not keep a file from being added. A point library SHALL be checked as a
library and added as a library entry. Another TOML file without `[connector]` or `[library]` SHALL
be refused with its reason.

#### Scenario: Valid file
- **WHEN** a user uploads `line-3.toml`, a valid connector file
- **THEN** the repository holds an entry of type `tedge-dot-line-3` whose binary is that file

#### Scenario: File with a problem
- **WHEN** a user uploads `pump.toml` with `log_level = "loud"`
- **THEN** the dialog names the problem, does not add the file, and offers to open it in the editor

#### Scenario: Problem over two levels
- **WHEN** a user uploads `pump.toml` with `by = "sample"` in the connector's grouping and no duration at any level
- **THEN** the dialog names the problem and does not add the file

#### Scenario: File with a warning
- **WHEN** a user uploads a file with an alarm that can never be raised
- **THEN** the file is added

#### Scenario: Point library
- **WHEN** a user uploads `acme-meter.toml`, a valid Modbus point library
- **THEN** the repository holds a library entry of type `tedge-dot-points.modbus.acme-meter`

### Requirement: Point libraries
The OT connectors page SHALL list, as point libraries in a second list, the repository entries
whose configuration type starts with `tedge-dot-points.`, with their name, description, protocol,
library name and last update, and SHALL offer the same actions as for connector files. A library
entry SHALL have the type `tedge-dot-points.<protocol>.<name>`, where `<protocol>` is its
`[library] protocol` and `<name>` follows the file name rule. The editor SHALL validate a library
with the contract's point-library schema. Its form SHALL show the library's points in the points
table and point drawer, without devices, a connection line or last values, and its `[library]`
settings in Library settings, a bottom drawer. Deleting a library that connector entries reference
SHALL name those entries before it asks for confirmation.

#### Scenario: Library list
- **WHEN** the repository holds `tedge-dot-line-3` and `tedge-dot-points.modbus.acme-meter`
- **THEN** the page lists `tedge-dot-line-3` under Connector files and `acme-meter` (Modbus) under Point libraries

#### Scenario: New library
- **WHEN** a user adds the Modbus library `acme-meter` with one valid point
- **THEN** the repository holds an entry of type `tedge-dot-points.modbus.acme-meter` with that file

#### Scenario: Library in the form
- **WHEN** a user opens the OPC UA library `acme-line`
- **THEN** the form shows its points in the points table, and Library settings hold its device type, version, description and namespaces

### Requirement: Library references
A device's `points_from` SHALL only name libraries that exist for the file's protocol: repository
libraries and the libraries the tedge-dot packages install. A path or an unknown name SHALL be a
validation problem that prevents saving. Device settings SHALL offer the available libraries as an
ordered list, to add, move and remove, and the points table SHALL show the points a device inherits,
marked with their library and resolved with the contract's rules (§3.4). An inherited point's drawer
SHALL be read-only and SHALL offer Override, which makes its fields editable; Apply SHALL then add a
point with its id to the device, holding what the user changed. On a gateway's OT connectors tab,
the libraries the gateway manages SHALL also exist, with the points of their newest content, and an
unknown name SHALL be a warning that Install asks to confirm instead of a problem, because a package
can install libraries the plugin doesn't know. A path SHALL stay a problem there. The access of a
device's point that patches a library's point SHALL be checked against what the point has in the end
(§3.4): an address of its own replaces the library's, and the library's other settings stay. An
access that the connectors then refuse SHALL be a problem at the point's access, and SHALL say that
the point needs its own node ID, or its own method address, when that solves it.

#### Scenario: Unknown library
- **WHEN** a Modbus device names `points_from = ["acme-meter-v3"]` and no such library exists
- **THEN** Device settings name the unknown library, the device's tab is marked, and Save stays disabled

#### Scenario: Packaged library
- **WHEN** a Modbus device names `points_from = ["demo-sim"]`
- **THEN** the reference is valid and the points table shows the points of the packaged `demo-sim` library, marked `demo-sim`

#### Scenario: Override
- **WHEN** a device references `acme-meter` and has its own point with the id of an inherited one
- **THEN** the points table shows one row for that id, marked as overriding `acme-meter`

#### Scenario: Override in the drawer
- **WHEN** a user opens the inherited point `voltageL1` of `meter07`, chooses Override, sets the unit to `kV` and chooses Apply
- **THEN** `meter07` has a point of its own with the id `voltageL1` and the unit `kV`, and its other values are still the library's

#### Scenario: Override dropped
- **WHEN** a user chooses Override in the drawer of `voltageL1` and then Cancel
- **THEN** the file is unchanged

#### Scenario: Library managed by the gateway
- **WHEN** a file on the tab of a gateway that manages `tedge-dot-points.modbus.energy-meter` names `points_from = ["energy-meter"]`, which the repository doesn't hold
- **THEN** the reference is valid and the points table shows the points of the gateway's `energy-meter.toml`

#### Scenario: Unknown library on the tab
- **WHEN** a file on the tab names `points_from = ["acme-meter-v2"]`, which neither the repository, the packages nor the gateway's managed files hold
- **THEN** the editor warns at that device, and Install asks to confirm before it sends the file

#### Scenario: Override with another kind of access
- **WHEN** a user overrides the inherited point `flow`, which has the data type `float32` in the library, and sets its access to `call_method`
- **THEN** the access field says that the library's point is a value, and Install and Save stay disabled

#### Scenario: Method of a library read as a value
- **WHEN** a user overrides the inherited method `start`, sets its access to `read` and chooses Apply
- **THEN** the access is a problem that says the point needs its own node ID, since the library's point is a method, and Install and Save are disabled

#### Scenario: Method of a library read at its own node
- **WHEN** the user then picks a node with Browse, chooses Use node and Apply
- **THEN** the point has its own node ID and data type, the file has no problem, and Install and Save are enabled

### Requirement: Sending with libraries
Sending a connector file to a gateway SHALL first add the repository libraries its devices
reference and the gateway does not offer: register them together with the file in one confirmed
edit, send them, and send the connector file only after they succeeded. Libraries the gateway
already offers SHALL not be sent again.

#### Scenario: Missing library
- **WHEN** a user sends `line-3`, whose device references `acme-meter`, to a gateway that offers neither
- **THEN** one confirmation shows both `[[files]]` blocks, the gateway offers both types, `acme-meter` is installed first and then `line-3`

### Requirement: Validation before saving
Before saving, the editor SHALL validate the content with the docs site's config builder
validation and the contract schema. It SHALL mark syntax errors at their line and column, and list
schema errors with the key they concern. Content with errors SHALL not be saved. The UI and the
config builder SHALL give the same verdict for the same content.

For OPC UA, the validation SHALL also make the security checks both connector builds make: a
policy that is neither a known name nor a policy's full URI, a mode other than `none`, `sign` or
`sign_and_encrypt` (in any case, or `signandencrypt`), a deprecated policy without
`allow_deprecated_security`, the mode `none` with a secure policy, and `sign` or
`sign_and_encrypt` with the policy `None`. A device with its own policy and no mode SHALL be
checked with that policy's default mode. Each error SHALL be reported at the field that sets the
value, in the device or in `[connection]`.

#### Scenario: Syntax error
- **WHEN** a user saves content with an unclosed string on line 12
- **THEN** the editor marks line 12 and nothing is uploaded

#### Scenario: Schema error
- **WHEN** the fourth point of the first device declares `datatype = "float33"`
- **THEN** the editor lists the schema's message for that point's `datatype`, and nothing is uploaded

#### Scenario: Mode that does not fit the policy
- **WHEN** a device declares `security_policy = "Basic256Sha256"` and `security_mode = "none"`
- **THEN** the editor reports the error at that device's `security_mode`, and nothing is uploaded

#### Scenario: Mode from the connection
- **WHEN** `[connection]` declares `security_policy = "Basic256Sha256"` and `security_mode = "none"`,
  and a device sets neither
- **THEN** the editor reports the error at `[connection]`'s `security_mode`

#### Scenario: What the connectors accept
- **WHEN** a device declares the full URI of `Aes256_Sha256_RsaPss` as its policy, or
  `security_policy = "None"` with `security_mode = "None"`
- **THEN** the editor reports no security error

### Requirement: Duplicate entries
Users SHALL be able to duplicate a connector file or point library entry. The copy SHALL open in
the editor as a new entry that is not saved yet, with the original's content, description and
device type, the name `<name> copy` and the file name `<file name>-copy` (with a number when that
is taken). The copy of a connector file SHALL get the service name `tedge-dot-<file name>-copy`,
written into the text without changing anything else in it.

#### Scenario: Duplicating a connector file
- **WHEN** a user duplicates the entry of `line-3.toml`, whose service name is `tedge-dot-line-3`
- **THEN** the editor opens a new entry with the file name `line-3-copy` and the service name
  `tedge-dot-line-3-copy`, and the repository is unchanged until the user saves

### Requirement: Delete entries
Deleting an entry SHALL ask for confirmation, then remove the entry and its binary.

#### Scenario: Confirmed delete
- **WHEN** a user confirms deleting an entry
- **THEN** the entry and its binary are gone from the repository

### Requirement: Send to a gateway or a group
Users SHALL be able to send an entry to one gateway, as a `c8y_DownloadConfigFile` operation with
the entry's type and binary URL, after registering the file if the gateway lacks the type. They
SHALL also be able to send it to a group, as a bulk operation with the same operation. Before a
group send, the UI SHALL list the gateways in the group that do not offer the type, or a repository
library the connector file references. A group send SHALL never register files.

#### Scenario: Send to a group
- **WHEN** a user sends an entry to a group of 12 gateways, 3 of which do not offer its type
- **THEN** the UI names those 3 gateways before sending, and one bulk operation is created for the group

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

### Requirement: Service name of a new connector file
In a new connector file, the editor SHALL set `[connector] service_name` to
`tedge-dot-<file name>` whenever the file name changes, a template is applied, or the protocol is
switched, as long as the current service name is missing, a template's `tedge-dot-<protocol>`, or
the one the editor set last. It SHALL keep a service name the user set, the service name of an
uploaded file, and that of an existing entry. It SHALL keep the rest of the file's text.

#### Scenario: New file from a template
- **WHEN** a user starts a new connector file from the `opcua` template and enters the file name `opcua2`
- **THEN** the service name is `tedge-dot-opcua2`, not the packaged example's `tedge-dot-opcua`

#### Scenario: The user's own service name
- **WHEN** a user sets the service name `line-4-pumps` and then changes the file name to `line-5`
- **THEN** the service name stays `line-4-pumps`

### Requirement: Warning for a packaged service name
The editor SHALL warn when a connector file's service name is that of an example connector file
the tedge-dot packages install in `/etc/tedge/plugins/ot`, unless the file has the example's file
name. The warning SHALL name the example file, SHALL offer to set `tedge-dot-<file name>`, and SHALL
not block saving.

#### Scenario: Example's service name in another file
- **WHEN** the connector file `line-4` has the service name `tedge-dot-opcua`
- **THEN** the editor warns that the packaged `opcua.toml` uses that name, and offers `tedge-dot-line-4`

#### Scenario: A file that replaces the example
- **WHEN** the connector file `opcua` has the service name `tedge-dot-opcua`
- **THEN** the editor shows no warning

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

### Requirement: Status of a file on the gateway
The tab SHALL show, for each file, where its content comes from and when: Written with the time of
the last successful send, from the gateway's `c8y_Configuration_<type>`, or Read with the time of
the newest snapshot, when no send is newer, or a snapshot taken after the send holds other content
or the sent file can't be read. It SHALL compare times as times. It SHALL show Reading while a
snapshot request runs, Installing while an install runs, Install failed after a failed send until
the next one, the number of unsent changes, and Not on gateway as "Registered file missing on the
gateway" describes. The pane SHALL show the content the status names, with the file's path and
service, and SHALL show the gateway's reason when the newest operation of the file is a snapshot
request that failed for another reason. The tab SHALL request a snapshot of a file only when the
file is selected and the tab has no content for it, right after each install, and on Sync from
gateway. It SHALL update the statuses when the gateway's operations change, also when a realtime
message is missed, and SHALL show an install that ran or still runs while the tab was closed when
it opens again.

#### Scenario: Last install
- **WHEN** `opcua-pump.toml` was sent successfully at 10:33 and read back right after
- **THEN** the list shows Written 10:33, and the pane shows the file that was sent

#### Scenario: File only read
- **WHEN** `modbus-press.toml` has no send record and a snapshot from 09:12
- **THEN** the list shows Read 09:12, and the tab requests no snapshot

#### Scenario: File without content
- **WHEN** a user selects `snmp-switches.toml`, which has neither a send record nor a snapshot
- **THEN** the tab requests one snapshot and shows Reading until it arrives

#### Scenario: Changed on the gateway
- **WHEN** a snapshot that Sync from gateway took after the last send holds other content
- **THEN** the list shows Read with that snapshot's time, and the pane shows the snapshot

#### Scenario: Sent file gone
- **WHEN** the binary of the last send of `modbus-press.toml` was deleted with its repository entry, and Sync from gateway reads the file
- **THEN** the list shows Read with the snapshot's time, and the pane shows the snapshot

#### Scenario: Read failed
- **WHEN** a snapshot request for `opcua-pump.toml` fails with `Config plugin 'nosuch' error: Plugin not found`
- **THEN** the pane stops showing Reading and shows that reason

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

### Requirement: History of a file
The History view SHALL list the file's newest 50 snapshots on this gateway, newest first, with their
times. For the version a user picks, it SHALL show the text, with passwords masked, and above it
what changed since the version before, by device and point in the words of the list of changes
("Editing a file on the tab"). When the two versions are the same, differ only in comments or
layout, or can't be compared, it SHALL say so, and for the oldest version there is that it is the
oldest. It SHALL read only the picked snapshot and the one before it. Open in editor SHALL make the
picked version an unsent change, to be installed like any other, and SHALL show it in Changes; it
SHALL ask first when the file has other unsent changes, which the version replaces. When the file
has no change, Changes SHALL say that there is nothing to install and SHALL lead to History.

#### Scenario: Back to an earlier version
- **WHEN** a user opens History for `opcua-pump.toml`, picks the snapshot of 3 Dec and chooses Open in editor
- **THEN** the editor holds that content as a change, and Install puts it on the gateway

#### Scenario: Earlier version over unsent changes
- **WHEN** a user changed the unit of `flow`, opens History, picks the snapshot of 3 Dec and chooses Open in editor
- **THEN** the tab asks before it replaces the change, and Cancel keeps it

#### Scenario: What changed in a version
- **WHEN** a user picks the snapshot of 3 Dec, which has the unit of `flow` as `m³/h`, and the one before it has `l/min`
- **THEN** History shows `Pump01 · flow` with `Unit m³/h, was l/min` above the text, and reads no other snapshot

#### Scenario: Same version twice
- **WHEN** a user picks a snapshot with the same content as the one before it
- **THEN** History says that it is the same as the version before

#### Scenario: Nothing to install
- **WHEN** a user opens Changes for a file without changes
- **THEN** the view says that there is nothing to install, and Show history opens History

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

### Requirement: Installing a file
Install SHALL put the pane's content on the gateway in steps, each shown with its state and its
operation:
- check the content with the editor's checks and "Checks against the gateway"; a problem stops the
  install;
- declare the file when the gateway doesn't support its type, as "Registering a file on a gateway"
  describes, together with the repository libraries the file references and the gateway doesn't
  support, which are then installed first, as "Sending with libraries" describes; the confirmation
  SHALL say that the entries it shows are added to `tedge-configuration-plugin.toml`;
- install first, also, a referenced repository library the gateway supports but that neither a
  send nor a snapshot shows on it, or that is Not on gateway, such as after a failed library send,
  following a send of it that hasn't finished instead of sending it again;
- ask once to confirm, naming them, when the change renames or removes measurements, compared with
  the gateway's current content;
- send the file as a `c8y_DownloadConfigFile` operation, with the binary of a repository entry when
  the content is that entry's unchanged, otherwise with an upload of the content, and follow the
  operation through PENDING, EXECUTING, and SUCCESSFUL or FAILED with the gateway's failure reason;
- request a snapshot of the file right after the send.

The send's status SHALL be the install's result. After SUCCESSFUL the status SHALL be Written, with
a link to check the data on the gateway's devices, and the installed change SHALL be done; an edit
made while the install ran SHALL stay as a change to the installed content. After FAILED the status
SHALL be Install failed, the step SHALL show the failure reason as the operation reports it, and the
change SHALL stay for Retry or Edit. A file SHALL have one install at a time, and the tab SHALL run
one install at a time. An install's steps, result and confirmation SHALL stay with its file when
another file is selected. An operation the gateway hasn't picked up SHALL show as pending, not as
failed, and leaving the tab SHALL not stop it. A step that shows as pending SHALL follow its
operation while the tab is open, and SHALL show its end, and the install's result with it, when the
gateway picks it up later. While a library's send is pending, the file SHALL not be sent, and the
pane SHALL say to install again once the gateway has the library. When Cumulocity reports the
gateway as unavailable, the pane SHALL say since when the gateway is offline, and an install that
runs meanwhile SHALL say that it waits for the gateway to connect. A step whose operation the
gateway hasn't picked up after 15 seconds SHALL say that it waits for the gateway, also before
Cumulocity reports it as unavailable.

#### Scenario: Changed measurement
- **WHEN** a user installs the change of Pump01's `flow` to `flowRate` in `opcua-pump.toml`
- **THEN** Install asks to confirm the renamed measurement, the gateway gets one `c8y_DownloadConfigFile` operation of type `tedge-dot-opcua-pump`, and after SUCCESSFUL and the read-back the list shows Written with the send's time

#### Scenario: New file
- **WHEN** a user installs the new connector file `line2-press`
- **THEN** Install shows its `[[files]]` entry for confirmation, the gateway supports `tedge-dot-line2-press`, and then gets the file

#### Scenario: Failed send
- **WHEN** the send fails with `No space left on device (os error 28)`
- **THEN** the step shows that reason, the list shows Install failed, the read-back shows the gateway's previous file, and the change stays in the editor

#### Scenario: Unchanged repository entry
- **WHEN** a user replaces the file with the entry "Press controller, hall 2" and installs it unchanged
- **THEN** the operation links to the entry's binary, and nothing is uploaded

#### Scenario: Gateway not reachable
- **WHEN** the gateway doesn't pick up the send while the tab waits
- **THEN** the step stays PENDING, and after a reload the list still shows Installing

#### Scenario: Gateway connects after the wait
- **WHEN** the send shows as pending because the gateway was offline, and the gateway connects and takes the file while the tab is open
- **THEN** the step shows as done and the install as Installed

#### Scenario: Retry after a failed library
- **WHEN** Install declared the library `tedge-dot-points.modbus.acme-meter` with `line2-press.toml`, the library's send failed, and the user chooses Retry
- **THEN** the library is sent again before `line2-press.toml`, without declaring it again

#### Scenario: Library pending
- **WHEN** the gateway doesn't pick up the send of a library that Install declared with `line2-press.toml` while the tab waits
- **THEN** `line2-press.toml` isn't sent, the pane says to install again once the gateway has the library, and the next Install follows that send instead of repeating it

#### Scenario: Edit during an install
- **WHEN** a user changes `opcua-pump.toml` again while its install runs, and the install succeeds
- **THEN** the list shows the newer edit as a change against the installed file

#### Scenario: Another file selected during an install
- **WHEN** a user selects `modbus-press.toml` while `opcua-pump.toml` installs
- **THEN** the pane of `modbus-press.toml` shows no install steps and keeps Install disabled until that install ends, and `opcua-pump.toml` shows its steps when selected again

### Requirement: Uploads of installed files
An upload for an install SHALL be a binary of type `tedge-dot-install`. When a send is SUCCESSFUL or
FAILED, the tab SHALL delete the `tedge-dot-install` binaries that the gateway's earlier sends of
that type used, except the last successful send's and a failed send after it. It SHALL delete
nothing when it only stops waiting, and SHALL never delete a binary of another type.

#### Scenario: Second successful install
- **WHEN** `opcua-pump.toml` was installed with upload A and is then installed successfully with upload B
- **THEN** A is deleted, B is kept, and `c8y_Configuration_tedge-dot-opcua-pump` links to B

#### Scenario: Failed install
- **WHEN**, after A was installed successfully, an install with upload B fails
- **THEN** A and B are kept, and a later successful install with upload C deletes both

#### Scenario: Repository entry's binary
- **WHEN** an earlier send of the type used a repository entry's binary
- **THEN** that binary stays

### Requirement: Checks against the gateway
Install SHALL first load the newest content in Cumulocity of the gateway's other connector files,
leaving out those Not on gateway, and SHALL then compare the file with them. A service name
another one uses SHALL stop the install, and the tab SHALL offer `tedge-dot-<file name>`. A device
name another one uses SHALL be a warning, and so SHALL another file whose content can't be loaded,
naming it.
The pane SHALL warn when the gateway's software list shows tedge-dot older than 0.0.13, which
applies a changed file only after a restart, and when Install would declare the first point library
of a protocol on a gateway whose thin-edge.io is older than 2.1, which doesn't create the library's
folder.

#### Scenario: Service name in use
- **WHEN** `line2-press.toml` has the service name `tedge-dot-modbus-press`, which the gateway's `modbus-press.toml` uses
- **THEN** Install stops, names `modbus-press.toml`, and offers `tedge-dot-line2-press`, also when the user chose Install before the content of `modbus-press.toml` was loaded

#### Scenario: Other file not readable
- **WHEN** the content of the gateway's `modbus-press.toml` can't be loaded
- **THEN** Install warns that it didn't check `line2-press.toml` against `modbus-press.toml`, and asks to confirm

#### Scenario: Old tedge-dot
- **WHEN** the gateway's software list shows tedge-dot 0.0.12
- **THEN** the pane warns that a changed file applies only after a restart

### Requirement: Devices in the editor
The form of a connector file SHALL open on its first device, also when another file was open before,
and after Add device on the added one, once. While the file has five devices or fewer, they SHALL be
tabs, each with the device's name and number of points. From six devices on, they SHALL be a list
beside the points, with a filter by name or address, and each entry SHALL show the device's name,
its address and, when the editor knows the gateway, its state. On a form narrower than 640 pixels,
the list SHALL be a select of the devices, each with its number of points, with Add device beside
it. Add device SHALL be the last tab, the last entry of the list or beside the select, and SHALL be
offered nowhere else. A file without devices SHALL show only Add device. Above the points, one line
SHALL show where the selected device connects (for OPC UA the endpoint, the security and the
sign-in; for Modbus the host and port or the serial port, and the unit id; for other protocols their
address), the device's type, and when Cumulocity last got data from it, with Edit, which opens
Device settings. A disabled device (`enabled = false`) SHALL say so in its tab or entry and in its
line. A device's state SHALL be the time Cumulocity last got data from its child device, a warning
with that time when Cumulocity reports the child device as unavailable, or No device yet when the
gateway hasn't registered it.

#### Scenario: Where a device connects
- **WHEN** a user opens an OPC UA file whose device has `endpoint = "opc.tcp://192.168.0.20:4840/"`
- **THEN** the line above the points shows `opc.tcp://192.168.0.20:4840/` without any drawer being opened

#### Scenario: Two devices
- **WHEN** a user opens `opcua-pump.toml`, which has the devices `Pump01` with 24 points and `Pump02` with 9
- **THEN** the form shows the tabs Pump01 24 and Pump02 9, then Add device, and the points of Pump01

#### Scenario: Another file
- **WHEN** a user shows the second device of `line1.toml` and then opens `line2.toml`, which has two devices, too
- **THEN** the form shows the first device of `line2.toml`

#### Scenario: Many devices
- **WHEN** a user opens `modbus-meters.toml`, which has 18 devices
- **THEN** the devices are a list beside the points, with a filter, and Add device is the list's last entry

#### Scenario: Many devices on a phone
- **WHEN** a user opens `modbus-meters.toml`, which has 18 devices, on a phone
- **THEN** the devices are a select with Add device beside it, and the points take the form's width

#### Scenario: Device that stopped sending
- **WHEN** Cumulocity reports the child device of `meter05` as unavailable, with its last message at 9:02 am
- **THEN** `meter05`'s entry in the list warns No data since 9:02 am

#### Scenario: Device filter
- **WHEN** a user types `10.0.0.17` into the device filter
- **THEN** the list shows only the devices whose address contains `10.0.0.17`, and Add device

### Requirement: Points table
The form SHALL show the selected device's points, its own and those it inherits, in a data grid with
the columns Point, In Cumulocity and, when the editor knows the gateway, Last value. Point SHALL
show the point's id, with its address, data type and unit below it. A long address SHALL be cut off
with the whole address in a tooltip, and SHALL not hide the data type. In Cumulocity SHALL show what
the point becomes, as "What a point becomes in Cumulocity" describes, each kind as a tag with the
icon of the Device Management tab where it shows up. Last value SHALL show what "Last value of a
point" describes. A disabled point (`enabled = false`) SHALL say so in its row. On a gateway's tab,
a point with changes that are not installed yet SHALL be marked in its row, with a color and for a
screen reader.

An alarm's tag SHALL show the alarm's severity with the icon and the color Cumulocity has for it,
also when the alarm's type is cut off, and SHALL name the severity in its tooltip and for a screen
reader.

Above the grid, a toolbar SHALL hold the kind filters and Add points, which offers Add point and the
sources "Adding points to a device" describes. The filters SHALL narrow the table to what the points
become in Cumulocity, Measurement, Alarm, Event, Parameter, Method and Not sent, each with the
number of points it holds. The grid's own header SHALL hold its title and, on the right, the search,
which SHALL find points by id, name and address. The title SHALL follow the filter: All points,
Measurement points, Alarm points, Event points, Parameter points, Method points or Points not sent,
with the number of points it shows and the device, or the library in a library's form, such as "24
in Pump01". While a search leaves some out, the title SHALL say how many of them match, such as "2
of 24 in Pump01".

Each row SHALL end in Edit, which opens the point as "Point drawer" describes, and, for a point of
the device's own, in Delete. Delete SHALL always show, also on a wide screen, where a Delete that
shows only while the pointer is over the row reads as missing. Inherited points SHALL carry their
library's name, as text in the row, and SHALL have Edit only.
Deleting a point that overrides an inherited one SHALL bring the library's point back.

Every point SHALL be selectable. While points are selected, a bar SHALL cover the grid's header with
their number, Export, Delete and Cancel; when the selection ends, the title and the search SHALL be
back, with the search as it was. Export SHALL download the selected points in the format "Point
lists" describes. Delete, in the bar as in a row, SHALL name the points it removes, ask for
confirmation and remove their tables as one form edit. It SHALL leave inherited points in place and
say so, and SHALL not show in the bar while only inherited points are selected. The selection SHALL
end with Cancel, after Delete, when another device or another file is shown, and when the file's
text is replaced from outside the form, such as by Discard. The table SHALL keep its search and its
kind filter for another device of the file and start on its first page; for another file it SHALL
start without them, as "Values of a former choice" describes.

A table too narrow for its three columns SHALL leave out Last value, and the kind filters SHALL wrap
when they don't fit on one line.

#### Scenario: Filter by kind
- **WHEN** Pump01 has 24 points and 3 of them declare an alarm
- **THEN** the filter offers Alarm 3, and choosing it shows those 3 points under the title Alarm points, 3 in Pump01

#### Scenario: Severity of an alarm
- **WHEN** Pump01's `pumpFault` declares the alarm `pumpFault_alarm` with severity critical
- **THEN** its tag shows `pumpFault_alarm` and Cumulocity's red icon for critical, and its tooltip says pumpFault_alarm · Critical

#### Scenario: Points that are not sent
- **WHEN** 2 points of Pump01 become nothing in Cumulocity, and a user chooses the filter Not sent
- **THEN** the table shows those 2 points under the title Points not sent, 2 in Pump01

#### Scenario: Methods are points
- **WHEN** Pump01 has the point `startPump` with `access = "call_method"`
- **THEN** its row shows Method under In Cumulocity, and the filter Method 1 shows it

#### Scenario: Delete a point from its row
- **WHEN** a user moves the pointer over the row of `lastCommand` and chooses Delete there
- **THEN** the editor names `lastCommand` and asks to confirm, and after the confirmation the TOML holds no table of it

#### Scenario: Delete two points
- **WHEN** a user selects `bearingTemperature` and `flow` and chooses Delete
- **THEN** the editor names both points and asks to confirm, and after the confirmation the TOML holds neither point's table

#### Scenario: Export two points
- **WHEN** a user selects `inflowTemperature` and `bearingTemperature` and chooses Export
- **THEN** the downloaded list holds those two points and no other

#### Scenario: Inherited points
- **WHEN** `meter07` inherits ten points from `em-3p-meter`
- **THEN** the ten rows carry `em-3p-meter` and end in Edit without Delete

#### Scenario: Inherited points selected
- **WHEN** a user selects the ten points `meter07` inherits from `em-3p-meter`
- **THEN** the bar shows 10 selected items with Export and Cancel, and without Delete

#### Scenario: Own and inherited points deleted
- **WHEN** a user selects an own point and an inherited point and chooses Delete
- **THEN** the confirmation names the own point and says that the library's point stays, and confirming removes only the own point

#### Scenario: Selection over a search
- **WHEN** a user searches for `Temperature`, selects one of the points found and chooses Cancel in the bar
- **THEN** no point is selected, and the header shows the title and the search for `Temperature` again, with the same points below

#### Scenario: Selection and another device
- **WHEN** a user selects two points of Pump01 and then shows Pump02
- **THEN** no point of Pump02 is selected, and the bar is gone

#### Scenario: Selection and another file
- **WHEN** a user selects the point of `press.toml` and then opens `boiler.toml`, which has one device with one point, too
- **THEN** no point of `boiler.toml` is selected, and the bar is gone

#### Scenario: Narrow table
- **WHEN** the points table is too narrow for Point, In Cumulocity and Last value
- **THEN** it leaves out Last value, and a point's drawer still shows it

#### Scenario: Table on a phone
- **WHEN** a user opens Pump01 on a phone
- **THEN** each row shows the point, In Cumulocity and Edit, and the kind filters wrap onto a second line

#### Scenario: Two points on one node
- **WHEN** the points `count` and `plc_count` of Line1 both read the node `ns=2;s=Count`
- **THEN** both rows show `ns=2;s=Count` below the point's id, without opening a point

#### Scenario: Search by address
- **WHEN** a user searches for `ns=2;s=Bearing`
- **THEN** the table shows only the 2 points whose address contains `ns=2;s=Bearing`, and the title says 2 of 24 in Pump01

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
it. Advanced SHALL hold the name, the description, the scaling, the value mode, whether the point
is enabled, the protocol's rarer keys and "Also set, kept as is", and SHALL say when the point has a
value map, which is edited in the TOML view. An inherited point's drawer SHALL be read-only, as
"Library references" describes.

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

### Requirement: Looking for a gateway to scan
While the scan dialog looks for gateways, it SHALL show that it is loading. Only after a search
without a search term that found none SHALL it say that no gateway announces
`c8y_ScanAddressSpace`, and what a gateway needs for it. With a term, it SHALL say No gateway found.

#### Scenario: Search still running
- **WHEN** a user opens Scan address space and the search for gateways takes three seconds
- **THEN** the dialog shows that it is loading for these three seconds, and no sentence that there is no gateway

#### Scenario: Search term without a hit
- **WHEN** a user searches for `zzz`, which no gateway's name contains
- **THEN** the dialog says No gateway found

### Requirement: What a point becomes in Cumulocity
The In Cumulocity section of a point's drawer SHALL show the kinds that apply to the point as cards
and SHALL write the point's `meta` as the flows read it (`flows/README.md`), changing only the keys
a card sets and keeping the other keys of `meta`. For a point that overrides a library's, the cards
SHALL start from what the point has in the end and write against the library's point, as "Override
of a library's point" describes:
- **Measurement** SHALL be on unless `meta.measurement = false` or the point's value, after its
  map, is a text, which the flows don't send as a measurement and the card SHALL say so. It SHALL
  offer the type, fragment and series, with the names in force as placeholders, resolved as
  contract §5.5 resolves them; in single output, the placeholders SHALL say that the gateway's
  `ot-measurement` settings apply. A `group` the point sets SHALL show as its type and fragment,
  marked deprecated, and SHALL be kept. Switching the card off SHALL write `measurement = false`.
- **Alarm** SHALL offer one card per alarm the point declares, and a way to add one, each with the
  condition, its limit or values, the hysteresis for above and below, the severity, the text, and
  under Advanced the type, with the flows' defaults as placeholders: major, `{point} is {value}` and
  `<point>_alarm`. A second limit the condition has SHALL show below it, such as Also below 10.
- **Event** SHALL offer one card per event the point declares, and a way to add one, each with when
  it is raised (on every change, with which a new one starts, when a condition starts to hold, or
  for every reading), the text, and under Advanced the type, with the flows' defaults as
  placeholders: `<point>_event`, and the text `{point} changed to {value}`, or `{point} is {value}`
  with a condition.
- **Parameter** SHALL be on by default for a point whose access lets the connector write it, and off
  for a read-only one, as contract §5.2 has it. Switching it off for a writable point SHALL write
  `parameter = false`, and switching it on for a read-only point `parameter = true`, with a note
  that Cumulocity shows its value read-only. It SHALL show the parameter set and key the point
  updates, or its fragment, with the names in force as placeholders. The set and the group SHALL
  take several names, separated by commas, written as a list; one name SHALL stay text.
- **Method** SHALL show for a `call_method` point, instead of the other cards, and SHALL say that
  Cumulocity calls it with a `c8y_CallMethod` operation.

An alarm or event SHALL offer the conditions the point's value, after its map, can meet: while true,
equals and not equals for a boolean; above, below, equals and not equals for a number; equals and
not equals for a text; and all of them when the value's type isn't known. Another limit or value
SHALL keep the rest of the condition, such as a second limit, the hysteresis and keys the editor
doesn't know. Another comparison SHALL take out the former one's limit or values, and take the limit
the rest has for it. Going back to a former choice of When SHALL give its condition back while
nothing of the condition was edited in between, for an alarm and for an event. A condition the file
has SHALL show in any case. A new alarm SHALL start with the first of these, without a limit or
value. A missing limit or value SHALL be a problem at its field, Value needed, which keeps Install
and Save disabled as any other. A condition that can never hold for the value's type, such as while
true for a number, or that always holds SHALL be a warning at its card and among the file's
warnings, such as Never raised: the value is a number, and SHALL not keep the file from being
installed. An event is raised when its condition starts to hold, so one whose condition always holds
SHALL say that it is never raised, unless it is raised for every reading. A card SHALL also say why
the flows skip its alarm or event: a type, a severity or a condition that isn't valid, or a type
another one of the point has. The file's warnings SHALL say the same, and that the alarm or event is
skipped. A delay of the alarm that is no duration SHALL be a problem instead, as "Alarm on a
device's connection" has it; as the card has no field for it, the card SHALL name its key. None of
this SHALL be among the file's problems and warnings for a point with `enabled = false`, its own or
its library's, or for the points of a device with `enabled = false`, as the connectors leave them
out.

A card that is on while the file has no entry for it SHALL say why: that a measurement is on by
default, and a parameter because of the point's access, such as `read_write`. Opening the point
SHALL not change the file.

A point that becomes none of these SHALL show Not sent in the table. On a gateway's tab, a card that
is on SHALL carry New while the installed file doesn't have that kind for the point, and with
several alarms or events, not that alarm or event.

#### Scenario: New alarm
- **WHEN** a user switches Alarm on for `bearingTemperature` and sets above `80`, hysteresis `2`, severity Critical and the text `Bearing at {value} °C`, and chooses Apply
- **THEN** the point's `meta` holds `alarm = { severity = "critical", text = "Bearing at {value} °C", when = { above = 80, hysteresis = 2 } }`, keeps its `measurement` table, and the row shows Measurement and Alarm

#### Scenario: Alarm on a number
- **WHEN** a user switches Alarm on for `flow`, which has `datatype = "float64"`
- **THEN** the card starts with Above and an empty limit that says Value needed, offers Above, Below, Equals and Not equals, and Install stays disabled until the limit is set

#### Scenario: Condition that never holds
- **WHEN** the file on the gateway has `alarm = { severity = "major" }`, which is raised while the value is true, for the number `flow`
- **THEN** the Alarm card shows While true and warns Never raised: the value is a number, the file's warnings name it, and a change to another point can be installed

#### Scenario: Skipped alarm
- **WHEN** the point `flow` has `alarm = { severity = "urgent", when = { above = 80 } }`
- **THEN** its card says Severity not valid, the file's warnings name the alarm and say that it is skipped, and the file can be installed

#### Scenario: Delay of a point's alarm
- **WHEN** the point `flow` has `alarm = { when = { above = 80 }, after = "soon" }`
- **THEN** its card says `after`: A number with ms, s, m or h, and Install is disabled until it is one

#### Scenario: Delay of an alarm that is switched off
- **WHEN** the point `flow` has `alarm = { when = { above = 80 }, after = "soon" }`, and the point or its device has `enabled = false`
- **THEN** the file has no problem, and a change to another point can be installed

#### Scenario: Measurement names
- **WHEN** the point `flow` has `meta = { measurement = { group = "process", series = "flow" } }`
- **THEN** the Measurement card shows the type and fragment `process` from `group`, marked deprecated, and the series `flow`, and changing the point's id to `flowRate` keeps the series `flow`

#### Scenario: Cards on by default
- **WHEN** a user opens `pumpSpeed`, which has `datatype = "uint16"`, `access = "read_write"` and no `meta`
- **THEN** the Measurement card says that it is on by default, the Parameter card that it is on because access is `read_write`, and the file stays unchanged

#### Scenario: Text value
- **WHEN** a point has `datatype = "string"` and no `meta`
- **THEN** its row shows Not sent, and the Measurement card says that text is not sent as a measurement

#### Scenario: Read-only parameter
- **WHEN** a user switches Parameter on for `firmwareVersion`, which has `access = "read"`
- **THEN** the card says that Cumulocity shows its value read-only, and after Apply the point's `meta` holds `parameter = true`

#### Scenario: Parameter without a measurement
- **WHEN** a user switches Measurement off for `pumpSpeed`, which has `access = "read_write"`, and chooses Apply
- **THEN** the point's `meta` holds `measurement = false`, and its row shows Parameter only

#### Scenario: Condition with two limits
- **WHEN** the point's alarm has `when = { above = 80, below = 10 }` and a user chooses Below
- **THEN** the limit is 10, and after Apply the condition is `{ below = 10 }`

#### Scenario: Comparison there and back
- **WHEN** the point's alarm has `when = { above = 80, below = 10, hysteresis = 2 }`, and a user chooses Below and then Above without changing a limit
- **THEN** the card shows Above 80 and Also below 10 again, and the point is as it was

#### Scenario: Event that is never raised
- **WHEN** the event of `count`, a number, has `when = { not_equals = "1" }`
- **THEN** its card warns Never raised: the condition always holds, and with Every sample on, Always raised: the value is a number

#### Scenario: Parameter in two sets
- **WHEN** a user types `control, maintenance` into Set
- **THEN** the text stays as typed, and after Apply the parameter has `set = ["control", "maintenance"]`

### Requirement: Override of a library's point
For a device's point that overrides a library's, the editor SHALL write only what differs from the
library's point, so that later changes to the library still arrive:
- Switching a card off that the library has on SHALL write `false` for `measurement`, `alarm`,
  `event` or `parameter`; switching one on that the library has at `false` SHALL write `true` or its
  table; and where the library already gives what is chosen, nothing SHALL be written.
- Switching a card, *Enabled* or *Publish samples* off and on again, or on and off again, SHALL give
  the point as it was.
- An alarm or event SHALL be written as a table with the differences when the library's and that
  table together give exactly what the card shows, and else as a list, which replaces the library's.
- *Enabled* and *Publish samples* SHALL show what applies without the key: the library's value, and
  for *Publish samples* what the point's cards and grouping need.
- A library's parameter set that is only a name is hidden by a table of the point. Another option
  SHALL take that name along only when it was in force before the edit.
- An address counts as a whole. The first address field that is changed SHALL therefore start from
  the library's address, without the keys of another way to name the point, such as `node_id` for
  `namespace` and `identifier`. A field of the address that is emptied SHALL get the library's value
  again, and the last field that names the point the library's way to name it, unless another way is
  in use or the file had the address without that field. An address SHALL go out of the file again
  when it has nothing but what the library's has, unless the file had it so before. In OPC UA, the
  node IDs taken over SHALL be in the numbering of the device's namespace table, which gets a
  namespace it lacks. A device without a table SHALL get the library's, unless another of its points
  uses the server's numbers.

An empty field SHALL show the library's value as its placeholder, with From `<library>` below it.
*Publish samples* SHALL name the alarm, event or parameter that needs samples while it is off.

#### Scenario: Alarm of the library switched off
- **WHEN** the library's `temp` has an alarm, and a user switches Alarm off on the device's override and chooses Apply
- **THEN** the device's point holds `meta = { alarm = false }`, and its row shows no alarm

#### Scenario: Switched off and on again
- **WHEN** the user switches that alarm on again and chooses Apply
- **THEN** the device's point holds no `meta`, and the alarm is the library's

#### Scenario: One value of the library's alarm changed
- **WHEN** a user sets the severity of the library's alarm to minor on the override
- **THEN** the device's point holds `alarm = { severity = "minor" }`, and the limit still comes from the library

#### Scenario: Limit of the library taken out
- **WHEN** the library's alarm has `above = 80` and a user chooses Below and 10 on the override
- **THEN** the device's point holds a list with the whole alarm, as a table couldn't take `above` out

#### Scenario: One field of the library's address changed
- **WHEN** the library's `temp` has `address = { node_id = "ns=2;s=Temp" }` and a user types `2` into Index on the override
- **THEN** the device's point holds `address = { node_id = "ns=2;s=Temp", index = 2 }`, and clearing Index takes the address out again

#### Scenario: Node ID of an override's address emptied
- **WHEN** that point has `address = { node_id = "ns=2;s=Temp", index = 2 }` in the file, and the user empties Node ID and leaves the field
- **THEN** Node ID has `ns=2;s=Temp` again, the address is as it was, and no field says Required

#### Scenario: Set name that isn't in force
- **WHEN** the library has `parameter = "setx"`, the device's point `parameter = { key = "k" }`, and a user types `control` into Group
- **THEN** the parameter is `{ key = "k", group = "control" }`, and typing `setx` into Set adds `set = "setx"`

#### Scenario: Point the library disables
- **WHEN** the library `pump-v2` has `enabled = false` for `spare` and a user opens its override
- **THEN** *Enabled* is off and says From pump-v2, and switching it on writes `enabled = true`

### Requirement: Data reporting of a point
The Data reporting section of a point's drawer SHALL offer Read by and Transmit, with the values in
force as placeholders:
- **Read by**: for a point the connector can subscribe to, such as an OPC UA variable, Subscription
  (the default) with its sampling interval, or Cyclic read (`subscribe = false`) with its poll
  interval; for a point that only arrives pushed, such as an SNMP trap, Received, without a rate;
  for any other point, Cyclic read with its poll interval. The interval in force SHALL be resolved
  as the connectors resolve it: the point, the device, then the connector, the poll interval's
  default of 2 s, and for the sampling interval the poll interval in force when no level sets one.
  Changing Read by SHALL take the interval of the former choice out of the point, as the connector
  would still use it, and changing it back before Apply SHALL bring it back.
- **Transmit**: Every reading, or On change (`report` with `on_change`) with the deadband and the
  settle time, both with At most every (`min_interval`) and a heartbeat (`max_interval`); and in
  grouped output (`[connector] output = "group"`) one value every interval, held or as aggregates
  (mean; mean, min and max; mean, min, max and last), as `grouping` by sample. Transmit SHALL show
  Every interval whenever the grouping in force is by sample, with or without a duration, and the
  duration SHALL be the one the file sets, also when it uses the older key `batch`. Choosing Every
  interval SHALL keep the duration in force and, without one, SHALL start with 1m. Until the drawer
  closes or shows another point, a choice taken back SHALL bring back what it held, and At most
  every and the heartbeat, which the choices share, SHALL stay as they were last set. At most every
  also holds back what Every interval sends: without aggregates its field SHALL show there while the
  table sets it or a value is in force, so that it can be seen and switched off. Since the
  connectors refuse aggregates with a `report` policy, choosing aggregates SHALL also switch off the
  report policy, own or inherited, and leaving them SHALL bring it back.

Every field for a duration, also in the settings drawers, SHALL drop spaces and add the unit to a
number without one, which means seconds, so that `10 s` and `10` become `10s` in the file. `0` SHALL
stay as it is. Once the field is left, it SHALL show what the file has. For anything that is no
duration, it SHALL say A number with ms, s, m or h, except in the two timeouts of the connector
settings, for which the connectors then use their defaults.

The deadband SHALL take a number from 0 or a percentage such as `2%`; a number SHALL stay a number
in the file, and other text SHALL be a problem at the field. Grouping by sample needs `every`, and
grouping by frame needs `window`; the connectors refuse a file where a point has neither its own nor
an inherited one. The editor SHALL check this on the grouping in force for each enabled point and
SHALL report it once, at the level that chose the policy, and at the field there. Clearing the
duration where one is inherited SHALL go back to that one, and where none is inherited it SHALL be
this problem, which keeps Install and Save disabled. In a point library, whose device may set the
duration, it SHALL be a warning. A key that the policy at its level refuses, and a duration out of
the connectors' range, SHALL be problems, too. The same goes for what only the levels together
decide about `report`: aggregates with a report policy in force at an enabled point, unless the
point's event is raised on every sample, SHALL be a problem, once, at the level that set the later
of the two. The drawer SHALL then name the report settings that are still on below the aggregates,
with a button that switches them off there. A heartbeat that is not longer than At most every in the
same table SHALL be a problem at the heartbeat. Where the two come from different levels, the
connectors accept the file and use twice At most every; the editor SHALL only warn, and the
heartbeat's field SHALL say which value is used. A problem of a `report` or `grouping` key without a
field in the drawer SHALL be shown at Transmit, with the key. The section SHALL say how many values
a day the choice sends at most. The point's other grouping keys SHALL be in its Advanced fold. A
method point SHALL have no Data reporting section, since the connectors refuse its keys there.

#### Scenario: Interval from the device
- **WHEN** Pump01 sets `sampling_interval = "2s"`, and `bearingTemperature` sets no interval
- **THEN** Read by shows Subscription with the placeholder 2 s and the hint From the device

#### Scenario: Cyclic read
- **WHEN** a user sets Read by to Cyclic read for `bearingTemperature`
- **THEN** Read by shows the poll interval in force, and after Apply the point holds `subscribe = false`

#### Scenario: Aggregates in grouped output
- **WHEN** the file sets `output = "group"` and no `report`, and a user sets Transmit for `bearingTemperature` to mean, min and max every 10 s
- **THEN** the section says up to 25,920 values a day, and after Apply the point holds `grouping = { aggregate = ["mean", "min", "max"], every = "10s" }`

#### Scenario: Interval with a space
- **WHEN** a user enters `10 s` as the poll interval of `flow` and chooses Apply
- **THEN** the point holds `poll_interval = "10s"`, and the editor reports no problem

#### Scenario: Older key for grouping
- **WHEN** a point has `batch = { group_by = "sample", every = "30s" }`
- **THEN** Transmit shows Every interval with 30s

#### Scenario: Aggregates under an inherited heartbeat
- **WHEN** the file sets `output = "group"` and `[connector] report = { max_interval = "30m" }`, and a user sets Transmit for `bearingTemperature` to mean every 10 s and chooses Apply
- **THEN** the point also holds `report = { max_interval = "0" }`, and the editor reports no problem

#### Scenario: Single output
- **WHEN** the file sets no `output`
- **THEN** Transmit offers Every reading and On change, and says that values every interval need grouped output

#### Scenario: Interval of the other way to read
- **WHEN** a point has `subscribe = false` and `poll_interval = "1m"`, and a user sets Read by to Subscription and chooses Apply
- **THEN** the point holds neither key, and Read by shows the sampling interval in force for the device

#### Scenario: Subscription with a poll interval
- **WHEN** a point without `subscribe` has `poll_interval = "5s"` in the file, and no level sets a sampling interval
- **THEN** Read by shows Subscription with the placeholder 5 s and the hint From the poll interval

#### Scenario: First choice of Every interval
- **WHEN** the file sets `output = "group"` and no grouping, and a user sets Transmit of `flow` to Every interval and chooses Apply
- **THEN** the drawer shows Every with 1m, and the point holds `grouping = { by = "sample", every = "1m" }`

#### Scenario: Duration without a unit
- **WHEN** a user types `10` into the cyclic read rate and leaves the field
- **THEN** the field shows `10s`, the file has `poll_interval = "10s"`, and typing `10` again shows `10s` again

#### Scenario: Duration cleared
- **WHEN** a user clears Every of a point, and no other level sets `every`
- **THEN** the field says Duration needed, such as 1m, and Install is disabled until it has one

#### Scenario: Duration cleared with one inherited
- **WHEN** a point holds `every = "7s"`, its device holds `every = "20s"`, and a user clears Every in the point's drawer
- **THEN** the field shows 20 s as its placeholder, and the editor reports no problem

#### Scenario: Policy without a duration
- **WHEN** the file sets `[connector] grouping = { by = "sample" }`, and none of its 24 points has an `every`
- **THEN** the editor reports one problem, `connector › grouping › every`, and Connector settings show it at Every

#### Scenario: Duration at the device
- **WHEN** the file sets `[connector] grouping = { by = "sample" }`, and each device sets `grouping = { every = "10s" }`
- **THEN** the editor reports no problem

#### Scenario: Choice taken back
- **WHEN** a user sets a deadband of 2% under On change, then chooses Every interval and then On change again
- **THEN** the deadband shows 2% again

#### Scenario: Deadband as a percentage
- **WHEN** a user enters `2 %` as the deadband of `flow` and chooses Apply
- **THEN** the point holds `deadband = "2%"`, and for `5` it holds the number `5`

#### Scenario: Every reading with limits
- **WHEN** a point has `report = { min_interval = "10s", max_interval = "1h" }`
- **THEN** Transmit shows Every reading with At most every 10s and Heartbeat 1h, and the section says up to 8,640 values a day

#### Scenario: At most every under Every interval
- **WHEN** the connector sets `report = { min_interval = "10s" }`, and a user sets Transmit of `flow` to Every interval
- **THEN** At most every shows with the placeholder 10 s, and `0` there switches it off for the point

#### Scenario: Report policy after aggregates
- **WHEN** `flow` holds `grouping = { aggregate = "mean", every = "10s" }`, and a user then sets At most every of its device to 10s
- **THEN** the editor reports one problem, `device "Pump01" › point "flow" › grouping › aggregate`, Install is disabled, and the drawer of `flow` says that At most every is still on, with Switch off

#### Scenario: Last aggregate taken out
- **WHEN** a point under Every interval has At most every 20s, and a user ticks mean and then unticks it
- **THEN** At most every shows 20s again

#### Scenario: Heartbeat shorter than At most every
- **WHEN** a user sets At most every to 1h and Heartbeat to 30m for `flow`
- **THEN** Heartbeat says Must be longer than At most every, and Install is disabled

#### Scenario: Shorter heartbeat from the connector
- **WHEN** the connector sets `report = { max_interval = "30m" }`, and a user sets At most every of `flow` to 1h
- **THEN** Heartbeat shows 30 min as its placeholder and says that 2 h is used, and the editor warns and keeps Install enabled

### Requirement: Values in force
In a point's drawer and the settings drawers, an empty field SHALL show as its placeholder the value
that applies: the device's, the connector's, a library's or the default, with a hint that says where
it comes from. The rarely set keys SHALL be in Advanced folds: one below Data reporting in a point's
drawer, one at the end of each settings drawer, and one in each alarm and event card. A fold SHALL
be open when a value inside it is set or has a problem, and closed otherwise; the user SHALL be able
to open and close it, and an open fold SHALL stay open while its drawer shows the same point or
settings, also after the problem is fixed. There SHALL be no switch between a basic and an advanced
form.

#### Scenario: Default as placeholder
- **WHEN** a file sets no `poll_interval` at any level
- **THEN** the poll interval in Connector settings is empty, shows 2 s as its placeholder, and says Default

#### Scenario: Advanced with a value
- **WHEN** a file sets `[connector] max_inflight = 8`
- **THEN** Connector settings open with the Advanced fold open, showing 8

#### Scenario: Advanced without a value
- **WHEN** nothing in the Advanced fold of Pump01's Device settings is set
- **THEN** the fold is closed

### Requirement: Drawers in the editor
A point, Connector settings, Device settings, Library settings and Add device SHALL open in a bottom
drawer, as the Codex describes it (`BottomDrawerService`), and not in a modal. A drawer SHALL span
the content area, and SHALL have a header with its title, a body that scrolls and a footer with its
buttons, centered as in the Codex and in view whatever the body holds. No drawer SHALL open over
another: a namespace tree SHALL show inside the drawer that offers it, and its list SHALL reach down
to the footer on a screen of any height, less what stands below it, such as Save as library, where
both have room. A click outside a drawer SHALL not close it. Cancel SHALL close the drawer and leave
the file unchanged. Escape SHALL do the same, but SHALL ask first when the drawer holds changes that
are not applied, and in Browse SHALL only go back to the point. Confirmations, such as Delete
device, SHALL stay modals and open over the drawer; Escape SHALL then close only the confirmation.
An open drawer SHALL take the focus on its first field, and a closed one SHALL give it back to the
control that opened it, or after a point's drawer as "Editor by keyboard and screen reader"
describes.

#### Scenario: Settings in a drawer
- **WHEN** a user chooses Edit on Pump01's line
- **THEN** Device settings open in a bottom drawer over the editor, with Cancel and Apply in its footer

#### Scenario: Escape with changes
- **WHEN** a user changes the endpoint in Device settings and presses Escape
- **THEN** the editor asks before it drops the change, and the file is unchanged either way

#### Scenario: Confirmation over a drawer
- **WHEN** a user chooses Delete device in Device settings, then presses Escape in the confirmation
- **THEN** the confirmation closes, and Device settings stay open with Pump01 unchanged

#### Scenario: Escape in the namespace tree
- **WHEN** a user chooses Browse in the drawer of `flow` and then presses Escape
- **THEN** the drawer shows `flow` again, with the changes made before Browse

#### Scenario: Namespace tree on a high screen
- **WHEN** a user chooses Browse in the drawer of `flow` on a screen 1300 pixels high
- **THEN** the list of nodes ends at the footer, with no empty room below it

### Requirement: Connector settings
Connector settings SHALL open from the editor in a bottom drawer, with the section titles on the
left and the fields on the right, and SHALL hold what applies to the whole file: Service (the
protocol, the service name, with From the file name while it is `tedge-dot-<file name>`, and the log
level), Data reporting defaults (those of "Data reporting of a point" for every device and point,
saying that each point can set its own, and Group by: how a device's readings are grouped, with
Window for frame and Every for sample, in grouped output and wherever the file sets a policy), the
protocol's shared settings from `[connection]` (for OPC UA the client's application name and URI,
the connect and request timeouts, and the default security), and in Advanced the output, the
requests in flight, the MQTT broker, the timeouts, the point library path as a list of folders, and
the measurement names of grouped output. Apply SHALL change the file in the editor as one edit, and
Cancel SHALL leave it unchanged; neither SHALL change anything in the repository or on the gateway.
Another Group by SHALL take out the keys of the former policy, which the connectors refuse beside
it. Switching the protocol SHALL ask for confirmation first, as it changes every device and point.
For a file without a protocol, the list SHALL show that none is chosen and say Required, and
choosing one, whichever it is, SHALL write it and change nothing else. A protocol the editor doesn't
know SHALL stand there by its name. Library settings SHALL do the same for a library's protocol, and
for a saved library SHALL offer only the one its type names.

#### Scenario: Apply
- **WHEN** a user sets the log level to `debug` in Connector settings and chooses Apply
- **THEN** the TOML holds `log_level = "debug"` in `[connector]`, the file shows 1 change, and the gateway gets no operation

#### Scenario: Cancel
- **WHEN** a user changes the service name in Connector settings and chooses Cancel
- **THEN** the file is unchanged

#### Scenario: File without a protocol
- **WHEN** a user opens Connector settings of a file whose `[connector]` has no `protocol`, chooses Modbus and chooses Apply
- **THEN** the list showed Choose a protocol and Required before, the TOML holds `protocol = "modbus"`, and the devices and points are unchanged

#### Scenario: Unknown protocol
- **WHEN** a file sets `protocol = "foo"`, and a user opens Connector settings
- **THEN** Protocol shows foo, and choosing Modbus asks for confirmation first

#### Scenario: Group by frame
- **WHEN** a user sets Group by to frame and leaves Window empty
- **THEN** Window says Duration needed, such as 500ms, and Install is disabled until it has one

#### Scenario: Another policy
- **WHEN** the file sets `grouping = { by = "sample", every = "1m", aggregate = "mean" }`, and a user sets Group by to time and chooses Apply
- **THEN** the TOML holds `grouping = { by = "time" }`

#### Scenario: Point library path
- **WHEN** a user enters `/etc/a, /etc/b` as the point library path and chooses Apply
- **THEN** the TOML holds `point_library_path = [ "/etc/a", "/etc/b" ]`, and the editor reports no problem

#### Scenario: Table in the connection settings
- **WHEN** an AVEVA PI file sets `auth = { method = "basic", realm = "plant" }`, and a user sets Auth method to bearer and chooses Apply
- **THEN** the TOML holds `auth = { method = "bearer", realm = "plant" }`, and Connector settings list `auth.realm` under Also set

### Requirement: Device settings
Device settings SHALL open from Edit on the device's line in a bottom drawer laid out like Connector
settings, with the sections Connection, Device, Connection alarm and Advanced:
- **Connection**: the protocol's address. For OPC UA, the endpoint, the security as one choice, and
  the sign-in as one of Anonymous, User and password, or Certificate, showing only the chosen one's
  fields. For Modbus, the transport, then only its fields: the host and port for TCP, the serial
  port and its settings for RTU, and the unit id. For a file without a protocol, Connector settings
  as the place to choose it, in place of the fields.
- **Device**: the name, unique in the file; the type, with the type the device inherits from its
  first library as placeholder; the point libraries; and in grouped output the measurement type,
  fragment and series of its points, with the connector's as placeholders, the series with the hint
  that it is for every point of the device.
- **Advanced**: the device's defaults for "Data reporting of a point", with the connector's as
  placeholders, saying that empty fields use the connector settings; for OPC UA the namespaces, the
  server certificate checks, deprecated security, plaintext passwords and the password file; the
  requests in flight, the default value mode and whether the device is enabled. It SHALL be open
  when one of its values is set, and SHALL name its fields while it is closed.

Delete device SHALL be at the end of Device settings, SHALL ask for confirmation and SHALL remove
the device's section. Apply and Cancel SHALL work as in Connector settings. Choosing a sign-in or
a transport SHALL remove the keys of the other choices on Apply.

#### Scenario: Device with a read interval of its own
- **WHEN** Pump01 sets `poll_interval` and a user opens its settings
- **THEN** Advanced is open and shows the value, and for a device without one Advanced is closed and names Cyclic read rate among its fields

#### Scenario: Sign-in fields
- **WHEN** a user picks User and password as the sign-in of Pump01
- **THEN** the drawer shows the user and the password, and not the certificate fields

#### Scenario: Modbus over a serial line
- **WHEN** a Modbus device has `transport = "rtu"`
- **THEN** the drawer shows the serial port, baud rate, parity, stop bits and data bits, and not the host and port

#### Scenario: Delete device
- **WHEN** a user chooses Delete device for Pump02 and confirms
- **THEN** the file holds no section for Pump02, and the form shows Pump01

### Requirement: Alarm on a device's connection
Device settings SHALL offer an alarm on the device's connection, in the section Connection alarm and
for every protocol, as `flows/README.md` describes it. It SHALL be off unless the device's
`meta.alarm` declares one. Switching it on SHALL write `alarm = {}`, with which the flow uses all its
defaults; switching it off SHALL take the key out, and a `meta` that is empty then. Each alarm SHALL
have:
- **When**: Not connected, which writes no `when`, Disconnected only or Degraded only. Another
  condition in the file SHALL show as one more choice, with its text, which SHALL stay on offer
  after another one is chosen, until the condition is edited.
- the severity, the text and the type, and *Raise after* and *Repeat after*, where 0 means off, with
  the flow's defaults as placeholders: major, `Connection to {device} is {value}: {reason}`,
  `link_alarm`, 1m and 10m.

Several alarms SHALL show one below the other, with Another alarm and Remove alarm as on a point.
`repeat_max` and other keys SHALL stay and be named.

The flow skips an alarm it can't use without a message. The card and the file's warnings SHALL
therefore say when a type, severity or condition isn't valid, when the condition can never hold, and
when the type is also that of another alarm of the device or of one of its points. These SHALL be
warnings and not keep the file from being installed. `after`, `repeat_after` and `repeat_max` SHALL
be durations as the connectors read them, where a number without a unit means seconds, also one
without quotes. Anything else SHALL be a problem, which keeps Install and Save disabled, and its
field SHALL say A number with ms, s, m or h. For `repeat_max`, which has no field, the card SHALL
say so below the fields. The alarm of a device with `enabled = false` SHALL not be among the file's
problems and warnings. On a gateway's tab, the pane SHALL also warn when the file declares such an
alarm and the gateway's software list shows tedge-dot 0.1.0 or older, which doesn't raise it.

#### Scenario: Switched on
- **WHEN** a user switches Connection alarm on for Pump01 and chooses Apply
- **THEN** the device has `meta = { alarm = {} }`, and the flow raises `link_alarm` with severity major once Pump01 was not connected for a minute

#### Scenario: Only when disconnected
- **WHEN** a user chooses Disconnected only, the severity critical and Raise after `5m`
- **THEN** the alarm is `{ severity = "critical", when = { equals = "disconnected" }, after = "5m" }`

#### Scenario: Duration without a unit
- **WHEN** a user types `30` into Raise after and leaves the field
- **THEN** the field shows `30s`, the alarm has `after = "30s"`, and the flow raises it after 30 seconds

#### Scenario: Duration without a unit in the file
- **WHEN** the file has `alarm = { after = "30" }`
- **THEN** nothing is reported, and the flow raises the alarm after 30 seconds

#### Scenario: No duration
- **WHEN** Raise after is `soon`
- **THEN** the field says A number with ms, s, m or h, the file's problems name it, and Install is disabled until it is one or the field is empty

#### Scenario: Type of a point's alarm
- **WHEN** the connection alarm and the alarm of the point `temp` have the type `hot`
- **THEN** a warning names `temp`

#### Scenario: Switched off
- **WHEN** a user switches the alarm off, and the device's `meta` has `owner` as well
- **THEN** `meta` keeps `owner` and has no `alarm`

#### Scenario: Older tedge-dot
- **WHEN** the file declares a connection alarm and the gateway reports tedge-dot 0.1.0
- **THEN** the pane and Install warn that tedge-dot 0.1.0 has no connection alarms yet

### Requirement: Points with the same series
In grouped output, the editor SHALL check each device's enabled points that become measurements for
two with the same type, fragment and series, with the names in force and the aggregates' endings. It
SHALL be a problem when one of the two is aggregated, as tedge-dot refuses the file, and else a
warning, as the values overwrite each other. It SHALL stand once at the table that gives the names:
the device's or the connector's `measurement`, the point, or the device's libraries. Aggregates
SHALL count only where the grouping in force is `sample`, and not for a point whose event is raised
for every reading.

#### Scenario: One series for the device
- **WHEN** a user sets the measurement series `T` for a device with two measurements
- **THEN** a warning at the series says that both get the series `T` and overwrite each other, and the file can be installed

#### Scenario: Same series with aggregates
- **WHEN** one of the two is sent as a mean
- **THEN** it is a problem, and Install and Save are disabled

### Requirement: Incomplete addresses
The editor SHALL report an address that doesn't name what to read, as tedge-dot refuses the whole
file for it. The problem SHALL stand at each missing field as Required, in connector files and in
point libraries, also for a device's point without any address, except for a method, whose IDs have
no fields, and SHALL keep Install and Save disabled. An address needs:
- for Modbus `table` and `address`; for CAN bus `message_name` and `signal_name`; for CANopen
  `index`; for PROFIBUS `direction` and `byte_offset`
- for OPC UA `node_id`, or `namespace` and `identifier`, and for a method `object_id` and
  `method_id`
- for SNMP `oid` or `trap`, none of them empty
- for AVEVA PI exactly one of `tag`, `path` and `web_id`

A point of a device SHALL be checked with the address it has in the end. One that comes from a
library SHALL show at the device's own point that patches it, and else where the device names the
library. It SHALL be only a warning while the device lists a library that isn't known, which could
replace the address. A point or device with `enabled = false` SHALL not be checked, as tedge-dot
leaves it out first. A place that has a problem already SHALL not get a second one, and a library's
point without any address SHALL be left alone, as it can patch another library's.

#### Scenario: Array index without a node
- **WHEN** an OPC UA point has `address = { index = 2 }`
- **THEN** Node ID says Required, the file's problems name the point, and Install and Save are disabled

#### Scenario: Node ID emptied
- **WHEN** a user empties Node ID, the only field of the address, on a device's point that no library has
- **THEN** Node ID says Required, and the drawer shows no other error for the address

#### Scenario: Incomplete address in a library
- **WHEN** a device inherits the point `temp` from `pump-v2`, whose address there is `{ index = 2 }`
- **THEN** a problem at the device's libraries says that the point `temp` of `pump-v2` needs `address.node_id`

#### Scenario: Two ways to name a tag
- **WHEN** an AVEVA PI point has both `tag` and `path`
- **THEN** Path says Only one of tag, path, and web_id

### Requirement: Problems before warnings
When a check finds a problem and a warning at the same place, the editor SHALL show the problem and
keep Install and Save disabled, whatever the order of the devices in the file.

#### Scenario: Warning first
- **WHEN** the first device raises the Heartbeat of the connector, which is a warning, and the second sets aggregates against it, which is a problem
- **THEN** the connector's Heartbeat shows the problem, as it does with the devices the other way round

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

### Requirement: Points for a new device
The Points step SHALL offer up to three sources: Browse server (OPC UA), Library, and Paste a list
for the protocols "Point lists" has an address for. It SHALL show no choice of source when there is
only one, and SHALL say in a few words how to go on without points where a source has none to offer.
- **Browse server** SHALL show as a tree the newest namespace file whose endpoint is the device's,
  and SHALL let the user pick another namespace file. Without a matching file, the step SHALL say
  so, SHALL say on a gateway's tab that the server can be scanned after Install, and SHALL offer the
  other namespace files, Library and Paste a list. When the namespace files can't be read, it SHALL
  show the error. Variables and methods SHALL be ticked in the tree and listed with the point each
  gives; one that gives none SHALL be disabled and SHALL say why, such as an array. Add device SHALL
  send no operation to the gateway.
- **Library** SHALL reference a library of the protocol, as Device settings do, and SHALL show its
  points.
- **Paste a list** SHALL take points as "Point lists" describes.

For points from the server or a list, what each becomes in Cumulocity SHALL be suggested by rules,
not by AI, and SHALL be changeable before Next: a method becomes a Method, a writable value a
Parameter without a measurement, a boolean with a word in its name that starts with `alarm`,
`fault`, `error` or `trip` an Alarm (`PumpFault`, `MotorTripped`, but not `UseDefault` or
`StripSpeed`), any other number or boolean a Measurement, and a text an Event. A point set to Alarm SHALL
get the condition a new alarm starts with, and while that has no limit or value, its row SHALL say
Value needed, which the user enters in the point's drawer after Add. Save as library SHALL be
offered to users who can add repository entries: when the device is added, it SHALL save the points
as a new point library in the repository, and the device SHALL reference that library instead of
holding the points.

#### Scenario: Points from a namespace file
- **WHEN** a user picks Browse server for `Pump02`, whose endpoint matches the newest namespace file, and ticks 9 variables
- **THEN** the step lists 9 points with their In Cumulocity suggestions, and Review shows them

#### Scenario: No namespace file for the endpoint
- **WHEN** a user picks Browse server for `Pump02`, whose endpoint `opc.tcp://10.0.4.22:4840` no namespace file has
- **THEN** the step says that no namespace file matches and that the server can be scanned after Install, offers the other namespace files, Library and Paste a list, and `gw-1` gets no operation

#### Scenario: Suggestions
- **WHEN** a user ticks the nodes `Flow` (Double), `Running` (Boolean), `PumpFault` (Boolean), `Mode` (String), `SpeedSetpoint` (Double, writable) and the method `startPump`
- **THEN** their points are suggested as Measurement, Measurement, Alarm, Event, Parameter and Method, and each suggestion can be changed

#### Scenario: Number as an alarm
- **WHEN** a user ticks `Pressure` (Double) and `PumpFault` (Boolean) and sets both to Alarm
- **THEN** the row of `Pressure` says Value needed and that of `PumpFault` doesn't, Review says that 1 alarm needs a value, and after Add the file shows 1 problem at that alarm until the limit is set

#### Scenario: Save as library
- **WHEN** a user ticks Save as library with the name `pump-v2` and adds the device
- **THEN** the repository holds the entry `tedge-dot-points.opcua.pump-v2` with the points, and the device holds `points_from = ["pump-v2"]` and no points of its own

### Requirement: Point lists
Paste a list SHALL take cells copied from a spreadsheet, separated by tabs, or a CSV file, with a
header row. The columns SHALL be accepted in any order and case: Point and Address are needed, and
Type, Unit, Scale, In Cumulocity and Access are optional, which the line below the field SHALL say.
Name and Tag SHALL count as Point, Register, Node ID and OID as Address, and Factor as Scale; when a
list has both, the column with the name given here counts. The preview SHALL name the columns it
doesn't use.
- **Point**: the point's id, unique in the device.
- **Address**: for Modbus a table and a 0-based address (`holding 9`, `input 0`, `coil 12`,
  `discrete_input 0`) or a register number of five or six digits as manuals write it (`40001` and
  `400001` are holding 0, `30001` input 0, `10001` discrete_input 0, `00001` coil 0); for OPC UA a
  node id; for SNMP an OID.
- **Type**: a data type of the contract that the protocol supports, such as `uint16` or `float32`.
- **Unit**: the point's unit. **Scale**: a factor applied to the value read
  (`transform.multiplier`).
- **In Cumulocity**: `measurement`, `alarm`, `event` or `parameter`; empty, the rules of "Points
  for a new device" suggest one.
- **Access**: `read`, `write` or `read_write`; empty, `read_write` for a parameter and `read` for
  the rest.

Each row SHALL be checked before it is added, and SHALL show the type, the unit and the scale it
got. A register number SHALL be converted, and the preview SHALL show the number pasted below the
address it became, and for a row left out only the address as pasted. A Modbus register row without
a type SHALL be read as `uint16`, with a warning, and a coil or discrete input as `bool`. A row that
cannot be read, or whose point an earlier row has, SHALL be left out with the reason. Nothing SHALL
be added before Next, or before Add in Add points. Download template SHALL give a file with the
header row and an example row for the protocol, and Export in the points table SHALL write the
selected points in the same columns, in the table's order, so that a list can be edited in a
spreadsheet and pasted into a device. A list SHALL hold only these columns. It leaves out a point's
other settings, such as its intervals, its measurement names and the settings of an alarm or event,
so a pasted alarm or event starts as a new one does. Of a point that becomes several things in
Cumulocity, In Cumulocity SHALL hold the first of measurement, alarm, event and parameter, and for a
point that isn't sent it SHALL be empty. Export SHALL leave out disabled points and the points a
list cannot hold, such as methods, and SHALL not show while the selection holds nothing else.

#### Scenario: Register number
- **WHEN** a pasted row has the address `30001`
- **THEN** the point reads input register 0, and the preview shows `30001` below its address

#### Scenario: Letter O for a zero
- **WHEN** a pasted row has the address `4OO12`
- **THEN** the row is left out with the reason that its address is neither a register number nor a table and address

#### Scenario: Register without a type
- **WHEN** a pasted Modbus row has no type
- **THEN** the point is read as `uint16`, and the row warns about it

#### Scenario: Columns in any order
- **WHEN** a list has the header `address;unit;point` in CSV
- **THEN** the rows are read by their headers

#### Scenario: Other column names
- **WHEN** a list has the header `Tag;Register;Type;Factor;Comment` and the row `flow;40001;uint16;0.1;outlet`
- **THEN** the preview shows `flow` with holding register 0 and `uint16 · × 0.1`, and says Not used: Comment

#### Scenario: Export and paste
- **WHEN** a user selects all points of `chiller1`, each of which becomes only a measurement or only an alarm, exports them and pastes the file into Add device for `chiller2`
- **THEN** the preview holds points with the same ids, addresses, data types, units and scales, each as a measurement or an alarm as before, and an alarm on a number says Value needed, as the list holds no limit

#### Scenario: Export of a measurement with an alarm
- **WHEN** a user exports `bearingTemperature`, a measurement with a critical alarm above 80 and the poll interval `1m`, and pastes the list into Add device
- **THEN** the point comes back as a measurement, without the alarm and the poll interval

#### Scenario: Only methods selected
- **WHEN** a user selects only `startPump` and `stopPump`, which are methods
- **THEN** the bar offers Delete and Cancel, and not Export

### Requirement: Last value of a point
When the editor knows the gateway, the Last value column SHALL show what Cumulocity last received
for each point on the device's child device, whose external ID is `<gateway's
c8y_Serial>:device:<device name>`: the newest value of the point's measurement series with its time,
whether its alarm is active with its severity and time, its newest event's time and text, its
parameter's value from the child device's managed object, and a method's last call with its status.

When the device is shown, the editor SHALL load these with one request each: the child device's
managed object, with its latest measurements where the tenant provides them, else one measurement
query for the recent minutes, newest first; its active alarms; its recent events; and its recent
operations. It SHALL then update them from realtime notifications while the device is shown, SHALL
not poll, SHALL send no request per point, and SHALL read nothing on the gateway. A measurement
point these hold no value for SHALL show No current value, as Cumulocity can still hold an older
one. The column SHALL say that there is nothing, as No current value, No alarm, No event, Not set
and Not called do, only once the request for that kind of value has been answered. While it is
loading, after it failed, and for a device the gateway hasn't registered, the cell SHALL stay empty.

The line above the points SHALL show the newest of these times. Before the gateway has registered
the device, the line SHALL show No device yet. After an install that adds a device, the editor SHALL
look for it again a few times within a minute, and whenever the device is shown, so that its values
show without a reload. Without a gateway the column SHALL not show.

#### Scenario: Measurement
- **WHEN** the newest measurement of Pump01's child device holds `bearingTemperature` = 47.9 °C at 10:41:12 am
- **THEN** the row of `bearingTemperature` shows 47.9 °C and 10:41:12 am

#### Scenario: Only an older value
- **WHEN** the tenant provides no latest measurements, and the newest measurement of `flow` is two hours old
- **THEN** the row of `flow` shows No current value, until its next measurement arrives

#### Scenario: Realtime update
- **WHEN** a new measurement of Pump01 arrives while its points are shown
- **THEN** the row shows the new value without a reload and without another request

#### Scenario: Active alarm
- **WHEN** `bearingTemperature` declares an alarm of type `bearingHot`, and that alarm of Pump01's child device is active with severity major since 10:38 am
- **THEN** the row of `bearingTemperature` shows the active alarm, major, since 10:38 am

#### Scenario: Device not registered yet
- **WHEN** Pump02 was added but not installed
- **THEN** its line shows No device yet, and the Last value cells of its points are empty

#### Scenario: Alarms can't be read
- **WHEN** a user without the permission to read alarms opens Pump01
- **THEN** its alarm points show an empty cell and not No alarm, and its measurements show their values

#### Scenario: Device just installed
- **WHEN** an install adds Pump02, and the gateway registers it 5 seconds after it took the file
- **THEN** Pump02's values show some seconds later, without a reload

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

### Requirement: OT connectors tab on any screen
From 992 pixels wide, the OT connectors tab SHALL show the file list and the editor pane side by
side in a card as high as the screen, each scrolling inside; the list SHALL take a third of the
width up to 270 pixels, and the pane the rest. A name cut off in the list SHALL show in full in a
tooltip. Below 992 pixels, the list SHALL sit above the pane, the page SHALL scroll, opening a
file SHALL bring the pane into view, and Discard and Install SHALL stay at the bottom of the screen,
above everything that scrolls. Below 768 pixels, where a version in History shows below the dates,
picking a date SHALL bring the version into view. The file's status, path and service SHALL scroll
with the form.

The TOML view, the diff and the text of a version SHALL take the height left in the pane, whatever
stands above or below them, such as the steps of an install or a warning, with a minimum height. The
last line SHALL always be reachable with the mouse wheel: at its end, the wheel SHALL scroll the
pane or the page around it. No empty room SHALL show below the last line, also after the window
changed its size.

#### Scenario: Wide screen
- **WHEN** a user opens the tab on a screen 2560 pixels wide
- **THEN** the file list is 270 pixels wide and the editor pane takes the rest

#### Scenario: Phone
- **WHEN** a user opens the tab on a phone and scrolls down Pump01's points
- **THEN** the page scrolls, and Discard and Install stay at the bottom of the screen

#### Scenario: Opening a file on a phone
- **WHEN** a user opens the tab of a gateway with 12 files on a phone and taps the last file
- **THEN** the page scrolls to the pane, which shows that file

#### Scenario: TOML view below the install steps
- **WHEN** an install of `opcua-pump.toml` has just ended and its steps show above the TOML view on a screen 900 pixels high
- **THEN** the mouse wheel over the editor reaches the file's last line, with the steps still showing

#### Scenario: Smaller window
- **WHEN** a user goes to the last line of `line6.toml` in the TOML view on a large screen and then makes the window smaller
- **THEN** the view ends with the last line, without empty room below it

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

### Requirement: Upload a namespace file
The Namespaces list SHALL accept a namespace file made elsewhere, compressed or not, check its
`format` and `version`, and store it as a `tedge-dot-namespace` binary with the metadata read from
the file. A file that is not a namespace file, or has a version the plugin does not know, SHALL be
refused with its reason.

#### Scenario: File from a laptop
- **WHEN** a user uploads `line1.json.gz` written by `opcua-scan browse --output tedge-dot-namespace`
- **THEN** the list shows it with the endpoint and node count from the file

#### Scenario: Plain export
- **WHEN** a user uploads opcua-scan's plain `--output json` export
- **THEN** the plugin refuses it and says it needs `--output tedge-dot-namespace`

### Requirement: Uploads replace their predecessor
An uploaded namespace file SHALL replace earlier uploaded files of the same device and server
endpoint, so the list keeps one per server. The dialog SHALL say that it replaced a file. Files
that gateway scans produced SHALL NOT be replaced by an upload.

#### Scenario: Upload again
- **WHEN** a user uploads a new scan of `plc-7` at `opc.tcp://plc-7:4840` and an uploaded file of that device and endpoint exists
- **THEN** the list shows only the new file, and the dialog says the earlier one was replaced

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

### Requirement: Method points in the editor check
The editor SHALL report, at the field concerned, a value setting on a `call_method` point (the
fields the contract excludes, such as `datatype`, `poll_interval`, `subscribe` or
`meta.parameter`) and, for OPC UA, a method address key on another point or a variable address
key on a method point, with the connectors' messages. Such a file SHALL NOT be saved. A point
without `access` SHALL count as another point where it can't be a method: on a device without
`points_from`, anywhere when it sets `datatype` or `mode`, and on a device whose libraries the
editor knows and none of which has a method point with its id. When the editor doesn't know one of
the libraries, it SHALL NOT report the point. In a library, such a point without `datatype` and
`mode` SHALL be a warning, which doesn't keep the file from being saved or installed, as the point
can patch a method point of a library listed before this one.

#### Scenario: Interval on a method
- **WHEN** a method point declares `poll_interval = "5s"`
- **THEN** the editor shows "does not apply to a call_method point" at that point's `poll_interval`, and Save stays disabled

#### Scenario: Method address on a read point
- **WHEN** a point with `access = "read"` has `address = { object_id = "...", method_id = "..." }`
- **THEN** the editor shows "applies only to a call_method point" at its `object_id`

#### Scenario: Method address on a point without access
- **WHEN** a library's point has `datatype = "bool"`, no `access` and `address = { object_id = "...", method_id = "..." }`
- **THEN** the editor shows "applies only to a call_method point" at its `object_id`

#### Scenario: Patch of a library's method point
- **WHEN** a device with `points_from = ["pump"]` has a point with only the `id` of the library's method point and an `address` with another `object_id` and `method_id`
- **THEN** the editor shows no problem there

#### Scenario: Not a method in the library
- **WHEN** a device with `points_from = ["pump"]` has a point with only an `id` and a method's `address`, and `pump` has no method point with that id
- **THEN** the editor shows "applies only to a call_method point" at its `object_id`

#### Scenario: Method without access in a library
- **WHEN** a library's point has only an `id` and a method's `address`
- **THEN** the editor warns that `access` is not set and that a method address needs `call_method`, and the library can be saved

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

### Requirement: Scan with the connector paused
The scan dialog SHALL offer to pause the device's connector during the scan, and SHALL offer to
scan again with it paused when a scan failed because the server had no session left.

#### Scenario: Busy controller
- **WHEN** a scan fails with `BadTooManySessions`
- **THEN** the dialog explains it and offers *Scan with the connector paused*, which repeats the scan with the same scope and `pause_connector`

### Requirement: Save and send
Opened without a gateway, the editor SHALL say that saving changes only the repository, and SHALL
offer *Save and send*, which saves and opens the send dialog for the saved entry. Opened for a
gateway, from its OT connectors tab or from a scan of that gateway, Save SHALL open the send dialog
preset to that gateway, as "Creating a file for a gateway" describes, and there SHALL be no separate
*Save and send*.

#### Scenario: Points added for a scanned device
- **WHEN** a user adds points from a scan of ThinEdgeChicago and selects Save
- **THEN** the entry is saved, and the send dialog sends it to ThinEdgeChicago, with the point libraries it needs

#### Scenario: Editor without a gateway
- **WHEN** a user opens an entry from the OT connectors page
- **THEN** the editor says that Save stores the file in the repository only, and offers *Save and send*, whose send dialog asks for a gateway

### Requirement: Secrets on screen
The plugin SHALL hide the values of passwords, tokens and communities on screen until the user
shows them: masked form fields, a blurred TOML view, and masked previews. It SHALL say that the
file keeps them as plain text and point to `password_file`.

#### Scenario: OPC UA password
- **WHEN** a connector file has `password = "..."` in a device's `protocol_address`
- **THEN** the form shows a masked field with a show button, the TOML view blurs the value, and the OT connectors tab's preview shows dots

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
