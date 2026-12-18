# Design

## Context

Three places show a namespace file's nodes today:

| Place | Component | Takes | Gives |
|---|---|---|---|
| Browse in a point's drawer | `tdot-node-browser` with `tdot-namespace-tree mode="pick"` | one node or field | the point's address, type and unit |
| Add device, Points | `tdot-namespace-tree mode="check"` and `tdot-new-points` | many nodes | points with a suggested kind |
| *Create from namespace* | `namespace-picker.component.ts`, its own tree and list | many nodes | points as the namespace file proposes them |

Each reads the list of namespace files, opens one, shows errors and drops late answers with its own
code. The third is a page: the editor hands it the file's text (`PickerContextService`), and the
page hands the result back (`PendingFileService`), also after a reload or the browser's Back. Most
of the requirement "Way back from Create from namespace" exists only because the editor is left.

The plain modules are in place: `namespace-file.ts` (index, search, rows), `namespace-points.ts`
(selection, matching by address, numbering), `suggest.ts` (kinds), `namespace-match.ts` (which file
belongs to a server), `points-model.ts` (a device's points with those of its libraries).

## Goals / Non-Goals

**Goals:**

- The same nodes give the same points, whether the device is new or exists.
- The user stays in the file, and all points added are one edit.
- One implementation for the choice of the namespace file, the tree and the table of new points.
- 200 000 nodes without a frozen browser, and the whole drawer without a mouse.

**Non-Goals:**

- Changing several points at once, and changing or removing points that exist: the points table and
  the point's drawer do that.
- Tabs on the OT connectors page, and what the parts of the Namespaces list are called
  (hame-c8y/tedge-dot#27). Only the step D11 describes is part of this change.
- New operations, or a scan of a device that isn't installed.

## Decisions

### D1. Browse server is a source of the Add points drawer

`AddPointsDrawerComponent` already takes a library or a pasted list, shows what each point becomes,
leaves out what the device has and gives its result back for one edit. It gets `server` as a third
source, so the form's `addPointsFrom` has no exception any more, and `pointsFromNamespace` goes away
from the form, the file editor, the pane and the editor page. Escape, the question before changes
are dropped, and the focus after Add work as for the other sources.

*Alternative:* a drawer of its own. It would repeat the frame, the checks for IDs in use and the
return of the focus.

### D2. Add device and the drawer share the part that turns nodes into points

`tdot-scan-points` holds the choice of the namespace file (D3), the tree (D4) and the table of new
points (D5). Its state is in `ScanPointsState`, an injectable that each drawer provides, as
`FormState` is today: the chosen file and its index, the ticked keys, the kinds and the IDs that
were changed. It gives `points()`, as `NewPoint[]`, and `namespaces()`.

The state can't be in the component: Add device shows its sources in a `@switch`, and a user who
looks at Library and returns must find the ticks again, as today.

Both drawers get the points from the same state, `ScanPointsState`, which makes them from
`checkedIds` in tree order, so they can't differ. What differs is input: the points the device has already
(none for a new device), and whether a scan is offered.

### D3. One choice of the namespace file

`tdot-scan-choice` is taken out of `tdot-node-browser`: the list from `scanChoices`, the note when
none belongs to the server, Scan again, Upload, loading, errors, and `Latest` for late answers.
Browse, the drawer and Add device use it.

- **Which file opens:** the newest of the endpoint. In a library, the endpoints of the devices that
  use it, in their order. A scan another gateway made never counts as one of the device
  (`scanChoices` has that rule).
- **The date** in the list is formatted with Cumulocity's date pipe in local time. Today it is the
  first ten characters of a UTC time.
- **Scan again** shows on a gateway's tab, beside the file's date. The dialog starts with the device
  the shown file was made from, if this gateway made it, and else with the open device. In a
  library, that picks the right one of several devices that use it.
- **No scan:** on the tab, `Installed` holds the file as the gateway has it. A device that isn't in
  it can't be scanned, because the scan reads the connection from the gateway's file, so the choice
  says *Install Pump02 first* in place of the button. A gateway without `c8y_ScanAddressSpace` gets
  one short line. Without the role for device control, there is no button, as today.
- **After Scan again**, the new file opens, and ticks, kinds and IDs of nodes that it still has
  stay. A scan replaces the old file, and it is the same server, so this is not another choice. With
  another file from the list, they go, as in Add device today.
- **The dialog's last button** says *Create from namespace* today, also in Browse, where it returns
  to the point. The host gives its label: *Browse server* in the drawers, *Create library* in the
  list.

### D4. The tree draws visible rows only and is one tab stop

`tdot-namespace-tree` gets `cdk-virtual-scroll-viewport` with rows of one height, as the page has
it.

**Keyboard.** Rows come and go while the tree scrolls, so a focused row can disappear under the
focus. The focus therefore stays on the tree itself, as it stays on the points table, and
`aria-activedescendant` names the current row. The points table reads its current row out in a live
region, because a grid's row says little; a tree's row has a level and states that a screen reader
should read itself. The keys are those of the WAI-ARIA tree: up and down, right to open or to the
first child, left to close or to the parent, Home, End. Space ticks, and Enter picks in Browse.
`scrollToIndex` brings the current row into the DOM before it is named. Each row has `aria-level`,
`aria-posinset`, `aria-setsize`, `aria-expanded`, and `aria-checked` in check mode. Chevrons and
checkboxes stay for the mouse, without a tab stop.

*Alternative:* the focus on each row with a moving `tabindex`. It is the more common pattern, but
needs every focused row kept in the DOM against the viewport's recycling.

**Speed.** Each row asks for its checkbox state, and the state of a folder walks everything below
it: at 200 000 nodes, the top rows walk the whole file on each change. `checkStates` computes all
states once per selection, from the leaves up over `index.order`, and rows read the result.

**Details.** Below the rows, the current node's path, description, type, unit and value (when the
scan read it), or why it gives no point. The area has a fixed height, so the rows don't move. It is
part of the tree's component, so `tdotFillDrawer` counts it in.

**Filters.** The search and *With points only* stay. Node class, data type and Writable go: the
search finds names and paths, and what a node gives shows in the table.

### D5. The table of new points

`tdot-new-points` stays a table, with these additions where its points come from a namespace file:

- **ID** is a field. A changed ID is kept by the point's key, in `ScanPointsState`.
- **Remove**, an icon button named after the point, unticks the node's point. With a search in the
  tree, finding the node again is the long way.
- **Problems.** An empty ID, one used twice and one the device has already, also through a library,
  are marked at the row, and Add or Next stays disabled. Above the table, *2 IDs to change* is a
  button that shows only these rows.
- **100 rows at a time**, then *Show more*. A folder can give thousands of points, and each row has
  a field and a select. Virtual scrolling would need rows of one height, but a row has two or three
  lines and its address wraps.

Nothing renames IDs by itself: the ID becomes the series in Cumulocity, so a silent `temperature_2`
would be a name nobody chose.

### D6. What the device reads already

A node counts as read when a point of the device has its address, through either namespace table:

- its own points, in the device's table, or without one in the server's numbers, as the scan has
  them (`matchTarget` has that rule);
- inherited points, in the table of the library that gives the address (`libraryNamespaces` in
  `override-address.ts`).

`deviceRows` gives both kinds, so `readNodes(rows, config, index, catalog)` maps the scan's point
keys to *On the device* or *In pump-v2*. `addressKey` learns the form `namespace` and `identifier`,
which it skips today, so those points are found, too, also by Browse's mark *Current*.

In the tree, such a node shows ticked and disabled, with the note. A folder counts it as ticked, so
a folder whose nodes are all read shows ticked and can't be changed, and a click on one with some
left takes only those. The note is per point: of a structure with five fields of which the device
reads three, a tick takes the other two.

Adding a library's point again would be an override. The point's drawer offers that, with what it
means, so the tree doesn't.

### D7. Adding is one form edit

Add gives `{ points, namespaces }`. `withScannedPoints` in `points-model.ts` writes both at once:
the points after the device's own, in the device's numbering (`translatePoint`), and the table with
the namespaces it lacked. A device without a table gets the scan's, as the page does: its numbers
are the server's, and so are the scan's. A library's table is `[library] namespaces`.

The form writes it with its `write`, as for a pasted list, so comments and layout stay, and the
table shows the first new point. `resultPoints`, `writeDevice`, `writeLibrary` and the two-step
writing were for removals and changes in the same step, and go away.

### D8. The server's diagnostics are ticked only by themselves

OPC UA defines the `Server` object with the node ID `i=2253`. `pointKeysTaken` leaves it and what is
below it out when a node above it is ticked, as it does with methods. A tick on `Server` or on a
node in it takes them. Its row says *Diagnostics*. The rule is by node ID, so a machine's own folder
named `Server` isn't affected.

### D9. Create library

The Namespaces list hands a new library to the editor (`PendingFileService`): the scan's protocol
and namespace table, the device's name as its file name, no points, and `browse`, the id of the
namespace file. The editor page shows it and opens the Add points drawer on that file. Cancel in the
drawer leaves the empty library, where *Add points* offers the rest.

The address keeps the scan's gateway, so that Save offers to send the library there, as today. With
it, Cancel in the editor leads to the gateway's tab today, also for a user who came from the OT
connectors page. The address therefore also says when the list on that page was the start, and
Cancel leads there.

### D10. What goes away

- `namespace-picker.component.ts`, `picker-context.service.ts`, and from `namespace-context.ts` all
  but `scanProtocol`, which moves to `namespace-match.ts`.
- In `editor-context.ts`: `fromTabParams`, `pickerOrigin`, `originDevice`, `isTabOf`.
- In `namespace-points.ts`: `changePoints` and `applyChange` but for the ID, `initialSelection`,
  `selectionChanged`, `retarget`, `marksLeft`, `resultPoints`, the writing functions.
- The handover of changes to a saved entry or a tab's file: `takeFor`, `takeForTab`, `giveBack`, the
  fields for them in `PendingFile`, and the form's `openDevice`, which only the page's way back
  sets. New files, uploads and copies still use `take`.
- The routes `ot-connectors/namespace` and `ot-connectors/namespace/:id`. Both redirect to
  `ot-connectors`; without that, the route `ot-connectors/:id` would take `namespace` for an entry's
  id.

Their tests go with them, except where a case holds for the new code (numbering, matching,
selection).

### D11. No Namespaces list on a gateway's tab

Browse server lists the gateway's namespace files, opens the newest of the device's server and scans
from where the nodes are picked. The list below the tab's files would repeat that, whichever file is
open, also a Modbus one. The card leaves the tab. On the OT connectors page it keeps Scan address
space, Upload, the gateway column, Create library, Download and Delete. Alternatives: keep it until #27 (two places to scan on one tab), or only hide it for Modbus files
(still twice for OPC UA).

### D12. Names in the row, and a preview

Concept A of the mock-up "Naming points while browsing a server". Before, the table had one kind per
point in a select and the names were the defaults: a type, fragment or set had to be fixed in each
point's drawer after Add.

- **Its own component.** The rows of a scan move from `tdot-new-points` to `tdot-scan-rows`, which
  keeps the ID field, Remove, paging and the filter of D5. `tdot-new-points` keeps the read-only
  rows of a library and the kind select of a pasted list in Add device.
- **The point's meta by key.** `ScanPointsState` keeps what the user changed at a point as its
  `meta`, by key, where it kept a kind. Without one, the point is the suggestion as before. A point
  made for a row is kept while its key, ID and meta stay, so a change in one row doesn't make every
  point again.
- **Toggles** are `withCard` of point-meta.ts, which the point's drawer switches with, so every
  combination the drawer allows is allowed here too.
- **Lines** read what is in force: `measurementNamesInForce` with the file, the device and the new
  point, the alarm and event defaults, `parameterPaths` with the device type in force. In single
  output the device and connector levels don't apply, as in the point's drawer.
- **The fields of a line** are `tdot-point-cards` with one card and no switch. Each open line has
  its own `FormState`, bound to the new point, so the cards write the point's meta as they do in the
  drawer, with the same hints of where a value comes from.
- **Checks** are a plain module, `new-point-names.ts`: a set name or literal fragment that isn't a
  plain identifier is to fix, as ot-parameter-state skips it; a series twice (as `seriesProblems`
  compares, also with the device's points) or a key twice in a set is a warning, as is Value
  needed. They run on the names of each point, made once per point.
- **Preview** is a model of the same module: measurement types with fragments and series, sets with
  keys, alarm and event types, and the JSON as Cumulocity stores it (doc/measurement-output.md, the
  defaults of ot-alarm and ot-event, the twin fragment of contract §5.2). A value is the node's value
  when scanned, else a placeholder by its kind. Of many entries, rows are closed and lists show 3.
- **The host gives the context**: the connector form the file, the device and its type in force;
  the library form the library; Add device the file without the new device, whose names are those of
  a device without settings of its own.

Alternatives: rules per kind for all points (concept B), not in tedge-dot and dropped; names set for
many points at once, dropped from the mock-up; a flat table in Preview, which didn't show how series
group into fragments and measurements.

## Risks / Trade-offs

- [The change of several points goes away before there is a bulk action in the table] → a device's
  sampling interval, cyclic read rate and measurement names are in Device settings, for all its
  points. The release highlight says so. What is left is one by one, or in the TOML view.
- [A large move of code that Add device has in use] → the plain modules keep their tests, and the
  walk through Add device and Browse is repeated in the app, with the keyboard and at each width.
- [Screen readers differ in their support for `aria-activedescendant` in a tree] → checked with
  VoiceOver before the pull request; if it doesn't read the rows, a live region does, as in the
  points table.
- [A device without a namespace table whose server was changed since the scan: its points can match
  the wrong nodes] → as today. The date beside the file shows its age, and Scan again is next to it.
- [Old links to the page] → they lead to the OT connectors page, where the list is.

## Migration Plan

Only the plugin changes, in one pull request. Files, entries and stored namespace files stay as they
are. An unsent change on a gateway's tab is kept in the browser as before. Rollback is the former
plugin version.

`opcua-namespace-browser` was archived before this change, as this one modifies and removes
requirements it adds. Its open task 5.4, 200 000 nodes in the app, is done here.

## Open Questions

None. The three questions of hame-c8y/tedge-dot#26 are decided above: several points at once in a
change of its own, the search and *With points only* as the filters (D4), and the node's details
below the tree (D4).
