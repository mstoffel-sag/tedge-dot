## Why

A file declared on a gateway that has no file at its path can't leave the OT connectors tab
(thin-edge/tedge-dot#203). Add file with *File already on the gateway* declares the file right
away, and when the gateway doesn't have it, the tab shows it as Not on gateway. Discard and Install
are then disabled, as there is no change to drop or send, and the only action is Create file. The
user who typed the wrong name, or picked the wrong start, can't take it back.

A first Install that declares a new file and then fails to send it ends the same way: after
Discard, the file stays as Install failed with an empty pane, until someone chooses Sync from
gateway.

## What Changes

- **Remove declaration for a file that is Not on gateway.** Beside Create file, the pane offers
  Remove declaration. After a confirmation that shows the entry and says that no file is deleted,
  the UI takes the entry out of the gateway's `tedge-configuration-plugin.toml`, waits until the
  gateway no longer supports the type, and the file leaves the list. The rest of the list stays as
  it is, byte for byte.
- **One edit of a gateway's list at a time.** A declaration or a removal that starts while another
  one of the same gateway runs, such as Add file's Declare during a removal, waits for it, so that
  neither sends a list without the other's change. Across browsers and users, a declaration or a
  removal sends nothing when the list was read again since it read it, as the other edit starts so.
  thin-edge.io replaces the file without a check of its own.
- **Discard reads a file the tab has no content of.** When Discard drops the change of a declared
  file of which nothing was read from the gateway, the pane reads it, so that a file that isn't
  there shows as Not on gateway, with Remove declaration. A file that is Not on gateway shows
  Create file and Remove declaration also when the tab has its content from an earlier send, which
  stays below them.

The tab still offers no action that deletes a file on the gateway.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `device-management-ui`: Remove declaration on the OT connectors tab, how the UI takes an entry
  out of the gateway's list, and the read after Discard.

## Impact

- `ui/`: `registration.ts` (`planRemoval`), `register-flow.ts` (`removeDeclaration`),
  `connector-operations.service.ts`, `gateway-files.service.ts`, `file-pane.component.ts` and
  `confirm-install.component.ts`, with unit tests for the plan and the flow.
- No gateway operation, command or script is added: the removal sends the list as Declare does.
- `doc/c8y-connector-files.md` and the highlight `changes/remove-missing-declaration.md`.
