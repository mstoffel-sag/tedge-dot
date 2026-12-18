## 1. Removal of an entry

- [x] 1.1 `planRemoval` in `registration.ts`: find the one entry of the type, cut out its lines with this plugin's comment and one blank line, check that the rest reads back as before; refuse another path, a type declared twice and a list it can't cut cleanly
- [x] 1.2 `removeDeclaration` in `register-flow.ts`: fresh snapshot, confirmation, send, wait until the type is no longer supported
- [x] 1.3 Unit tests for the plan and the flow
- [x] 1.4 Declarations and removals of a gateway one at a time in a browser tab, across the services' instances, with tests
- [x] 1.5 Refuse to send when the list was read again since, for declarations and removals alike; a quoted `[["files"]]` header; a removal waits for a gateway slow to drop the type, and says so when the wait ends; with tests
- [x] 1.6 An entry's type as thin-edge.io takes it: the path only when `type` is absent, with tests
- [x] 1.7 Declare and Remove declaration show the reason of a refusal or failure, not "A server error occurred." (`alertFailure`, with tests)

## 2. Tab

- [x] 2.1 Remove declaration beside Create file, with progress, for a file that is Not on gateway; none while an install or another removal runs
- [x] 2.2 The confirmation shows the entry and says that no file is deleted
- [x] 2.3 Discard of a declared file without content from the gateway reads it (`readsOnDiscard`, with tests)
- [x] 2.4 Create file and Remove declaration also above content from an earlier send or snapshot
- [x] 2.5 A change of a file Not on gateway stays when it equals that content and counts as one change, a new file; a change made during a removal stays as a new file, with tests
- [x] 2.6 Changes compares a file Not on gateway with nothing; its change stays until a send or read that succeeded confirms it, also while it is read; a change of a type the gateway no longer supports is listed as a new file, also after a removal whose wait failed; with tests

## 3. Documentation

- [x] 3.1 `doc/c8y-connector-files.md`
- [x] 3.2 The highlight `changes/remove-missing-declaration.md`

## 4. Checks

- [x] 4.1 UI tests, type check and build
- [x] 4.2 On the test gateway: *File already on the gateway* without a file, then Remove declaration, for a connector file and a point library; Discard of new files; a first Install whose send fails, then Discard and Remove declaration; a written file removed on the gateway; Add file's Declare during a removal; Create file with the content last written; a change during a removal; Reload after each
