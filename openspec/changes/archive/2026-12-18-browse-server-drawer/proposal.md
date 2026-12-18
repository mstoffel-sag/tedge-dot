# Proposal

## Why

*Add points > Browse server* leaves the file you are editing: it opens the page *Create from
namespace*, which sets points up in its own way. Add device has had a better version of the same
step since `points-first-editor`: a node tree beside a table with each point, its address and what
it becomes in Cumulocity. A review of both on 17 December 2026, with scans of a test server, found:

- **Different points from the same nodes.** Of 25 nodes, Add device makes 11 events. The page makes
  the same 11 *Not sent*, and doesn't show what a point becomes.
- **Settings that go wrong without a message.** Changed for several points, an interval without a
  mode does nothing, the interval `soon` is accepted and gives an error for each point in the
  editor, and nodes that are read-only on the server can be set to write.
- **Other words for the same settings**, such as Mode and Interval for Read by and Sampling
  interval, and two columns of the same checkbox, one to take a node and one to change several
  points.
- **Lost context and room.** From a gateway's tab, the device's header and tabs go away, and up to
  three cards above the tree repeat the file and the device. On a screen 900 px high, the main
  button is at 1,230 px. At 1,024 px, the settings of 13 of 17 points are cut off.
- **Library points look new.** The page compares nodes with the device's own points only, so a node
  that the device reads through a library can be added a second time.

## What Changes

- **Browse server opens a bottom drawer** (hame-c8y/tedge-dot#26) for the open device or library,
  with the tree and the points table of Add device. Add writes the points into the open file as one
  edit. Both drawers use the same part, so the same nodes give the same points.
- **The points table can do more**, in both drawers: the ID can be edited, a point can be removed
  from its row, and IDs that are empty or used already are marked at their row and can be shown
  alone.
- **New points are named in their row.** Each kind is a toggle, so a point can be a measurement and
  an alarm. Each kind has a line with the names it gets in Cumulocity, which opens its fields as in
  the point's drawer. A set name the flows would skip is to fix, a series or key used twice a
  warning. A *Preview* beside the table shows what Add creates, nested as Cumulocity stores it, with
  its JSON.
- **Nodes the device reads already are marked**, through its own points or a library's, and can't be
  added again. This is the second part of hame-c8y/tedge-dot#22.
- **The server's own diagnostics stay out** when a folder above them is ticked. *Server*, where OPC
  UA servers keep them, holds 161 points on the test server. A tick on *Server* itself still takes
  them, and its row says *Diagnostics*.
- **The drawer finds the scan.** It opens the newest namespace file of the device's server, or in a
  library, of a device that uses it, with the date in local time. *Scan again* and *Upload* are in
  the drawer. Where the gateway can't scan, or the device has to be installed first, it says so.
- **One tree for all three places** (hame-c8y/tedge-dot#24): Browse, Add device and the new drawer
  draw only the visible rows and work with the keyboard like a tree, also with 200 000 nodes. The
  current node's path, description and value show below it.
- **Create library** replaces *Create from namespace* in the Namespaces list: it opens a new library
  in the editor, with the drawer open on that namespace file.
- **The Namespaces list leaves the gateway's tab.** Browse server lists the gateway's namespace
  files and scans there. The list, with Create library, Download and Delete, stays on the OT
  connectors page.
- **The page *Create from namespace* goes away**, with its target choice, its filters by node class,
  data type and access, and its change of several points. To add to a library or device that exists,
  open its file. Old links to the page lead to the OT connectors page.

Not part of this change:

- **Changing several points at once.** Without the page, a new point's settings are changed one by
  one in its drawer. For all points of a device, Device settings already holds the sampling
  interval, the cyclic read rate and the measurement type and fragment. A bulk action in the
  editor's points table, for existing points too, is a change of its own.
- **Tabs on the OT connectors page**, the names of the Namespaces list's parts and the scan dialog
  (hame-c8y/tedge-dot#27).
- Removing points through the tree: that is done in the points table.
- Names set for many new points at once, and rules per kind for all points: tedge-dot has no such
  rules, and Device settings holds the names for all points of a device.
- Any change on the gateway or to the namespace file format.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `device-management-ui`: Browse server becomes a drawer; new requirements for that drawer, for
  choosing a namespace file and for a library made from one; the namespace tree, its selection rules
  and its keyboard use hold for every place that shows it; the gateway's tab loses the Namespaces
  list; the requirements for the page *Create from namespace* go away.

This change modifies requirements that `opcua-namespace-browser` added. That change was archived
first, on 2026-12-18.

## Impact

- `ui/`: `namespace-picker.component.ts` (1,122 lines), its two routes, the context it shares with
  the editor and the plain functions only it uses go away. The Add points drawer gets Browse server
  as a source; the scan, tree and table of Add device move into a part both drawers use; the tree
  gets virtual scrolling. The rows of a scan get their own component with kind toggles, name lines
  and a Preview, reusing the point's drawer's cards. The gateway's tab loses the namespaces card.
- The gateway: nothing changes. Scans use the operation gateways have today.
- Files already in the repository or on a gateway: nothing changes.
- Docs: *Points from a namespace scan* and *Add points* in `doc/c8y-connector-files.md`, which the
  docs site publishes, `ui/README.md`, and a release highlight.
