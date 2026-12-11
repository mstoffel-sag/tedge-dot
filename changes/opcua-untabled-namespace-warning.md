### OPC UA: a warning for node ids without a namespace table

Both builds now log one warning per device at startup when its points address a namespace above 0
(`ns=2;...`) and neither the device nor their point library has a namespace table. Such a point
reads whatever node the server has at that index, so a server that numbers its namespaces
differently after an update, or another instance of the same device type, makes it read another
node. Nothing else changes: the points work as before.

- To silence it, add the server's `NamespaceArray`, in index order, as `namespaces` in the
  device's `protocol_address` or in the library's `[library]` table. Point libraries made with
  **Create from namespace** already have one.
- The demo point libraries `demo-sim` and `demo-sim-structures` now have a namespace table.

See [Namespace tables](https://github.com/thin-edge/tedge-dot/blob/main/doc/connectors/opcua-connector-spec.md#39-namespace-tables-namespaces).
