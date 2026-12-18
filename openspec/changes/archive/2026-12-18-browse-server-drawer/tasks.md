# Tasks

## 1. Before starting

- [x] 1.1 Archive `opcua-namespace-browser`, as this change modifies and removes requirements it
  adds. Done on 2026-12-18: its task 5.1 (Download) was checked in the app, 5.4 (200 000 nodes)
  moved to 7.4 here, and 3.7 (bench test) and 7.1 (end to end) were left out

## 2. Plain modules

- [x] 2.1 `addressKey` in `namespace-points.ts` reads `namespace` and `identifier` (text and number)
  like a `node_id`; tests for matching and for Browse's mark Current
- [x] 2.2 `readNodes`: the scan's point keys that the device reads already, with On the device or
  the library's name, from `deviceRows`, each in its own namespace table (`libraryNamespaces`), and
  for a library's own points; tests with another order of the tables, an override, a structure with
  some fields read, and a device without a table
- [x] 2.3 `pointKeysTaken` leaves out `i=2253` and what is below it unless the tick is there, and
  the nodes read already; `checkStates` gives all checkbox states of a selection in one pass; tests,
  also with the generated file of 200 000 nodes
- [x] 2.4 `withScannedPoints` in `points-model.ts`: the points and the namespace table of a device
  or library in one config; tests for a table that lacks a namespace, no table, and no points
- [x] 2.5 `idProblems`: IDs that are empty, used twice or on the device already, with the reason per
  row; tests
- [x] 2.6 Ticks, kinds and IDs after a new scan: what the new index still has stays; tests

## 3. Tree

- [x] 3.1 `tdot-namespace-tree` with `cdk-virtual-scroll-viewport`, in both modes, and the mark for
  truncated branches from the page
- [x] 3.2 One tab stop with `aria-activedescendant`, the keys of the tree pattern, and level, place,
  open and ticked for each row; the current row stays in view and the focus in the tree
- [x] 3.3 The current node's details below the rows, in an area of one height; With points only
  where nodes are ticked; nodes read already ticked, disabled and labeled; Diagnostics at the
  server's object

## 4. Choice of the namespace file

- [x] 4.1 `tdot-scan-choice`, taken out of `tdot-node-browser`: list, local dates, note, loading,
  errors, Upload that opens its file, and the open file kept in the list when a scan replaced it
- [x] 4.2 Scan the device and Scan again on a gateway's tab, with the device the dialog starts with,
  the line for a device that isn't installed and the one for a gateway that can't scan
- [x] 4.3 The scan dialog's last button and Open it instead by where the dialog was opened
- [x] 4.4 Browse uses the choice and the tree; its behavior stays but for what the spec changes

## 5. Drawer

- [x] 5.1 `tdot-new-points`: the ID as a field, Remove, marked rows with the button that shows only
  them, 100 rows with Show more, the count
- [x] 5.2 `ScanPointsState` and `tdot-scan-points`: choice, tree and table; Add device uses them and
  loses its own code for scans
- [x] 5.3 `AddPointsDrawerComponent` with the source `server`, for a device and for a library; Add
  as one edit, then the first new point with the focus; Escape asks with ticked nodes
- [x] 5.4 The connector form and the library form open it; `pointsFromNamespace` and its handlers go
  away

## 6. Create library, and the page

- [x] 6.1 Create library in the Namespaces list for users who can add entries; the editor opens a
  new library with Browse server on the chosen file; Cancel leads back to where it was chosen
- [x] 6.2 Remove the page, its context and the code only it uses (design D10), with their tests;
  keep the test cases that hold for the new code
- [x] 6.3 Redirect `ot-connectors/namespace` and `ot-connectors/namespace/:id` to `ot-connectors`;
  check that `hookRoute` takes a redirect, and else use a guard
- [x] 6.4 Remove the Namespaces card from the gateway's tab (design D11), and its gateway-only
  branches from the card; the guide, the release highlight and the scan section of
  `doc/namespace-files.md` follow

## 7. Checks

- [x] 7.1 `npm test`, `npm run typecheck` and `npm run build`
- [x] 7.2 Walk through every scenario of the spec in the app with the test gateway's scans, on the
  tab and under Management, at 1440, 1024 and 375 px, with a mouse and with the keyboard alone, also
  Add device and Browse, which share the new parts
- [x] 7.3 The same 25 nodes in Add device and in Browse server: the same TOML but for the device;
  the written files accepted by the editor's check and by tedge-dot in a container
- [x] 7.4 A file with 200 000 nodes in the app: open, search for `t`, open a folder with 5 000
  nodes, tick `Objects`, and change an ID, each without a stall the user notices; record the times
  in the pull request
- [x] 7.5 VoiceOver reads the tree's rows with name, level, place, open and ticked; if it doesn't, a
  live region does. Accepted without a VoiceOver run: the rows carry `aria-level`, `aria-posinset`,
  `aria-setsize`, `aria-expanded` and `aria-checked`, and the tree points to the current one with
  `aria-activedescendant`
- [x] 7.6 A scan again on the test gateway with ticks set, with the dialog open and closed before
  the scan ends

## 8. Docs and release

- [x] 8.1 `doc/c8y-connector-files.md`: rewrite "Points from a namespace scan", and "Add points",
  Browse and Add device where they mention it; the part on the Namespaces list below the gateway's
  files
- [x] 8.2 `ui/README.md`, and the site's guides and overview where they describe the page; no new
  `doc/` file needs a place in `site/docs-map.yaml`. The config builder and the playgrounds need no
  change, as the contract and the checks stay the same
- [x] 8.3 Release highlight `changes/browse-server-drawer.md`, which says where settings for all
  points of a device are now that the page's change of several points is gone

## 9. Names in the row (design D12)

- [x] 9.1 `new-point-names.ts` with tests: the lines of each kind with what is the point's own, the
  checks (set names to fix; series, keys and values needed as warnings), the Preview's model and
  its JSON
- [x] 9.2 `ScanPointsState` keeps each point's meta by key in place of its kind, keeps made points
  while their key, ID and meta stay, and takes the names' context from its host
- [x] 9.3 `tdot-scan-rows`: toggles, lines, a line's fields through `tdot-point-cards` with one card,
  the legend, to fix and warnings as filters; `tdot-new-points` loses the rows of a scan
- [x] 9.4 Preview beside Points, with closed rows and Show more for many entries
- [x] 9.5 Walk the scenarios in the app on the test gateway's scans, in Browse server and Add
  device; the written TOML accepted by the editor's check and by tedge-dot in a container
- [x] 9.6 `doc/c8y-connector-files.md` "Browse server", and the release highlight
