### Remove the declaration of a file that is not on the gateway

A file declared on a gateway that has no file at its path, such as one added with *File already on
the gateway* under the wrong name, could no longer leave the **OT connectors** tab. Now:

- A file that is **Not on gateway** offers **Remove declaration** beside **Create file**. It shows
  the entry and takes it out of the gateway's `tedge-configuration-plugin.toml`, leaving the rest
  of the list as it is. No file on the gateway is deleted.
- After a first install that declared a new file and failed, **Discard** reads the file from the
  gateway, so it shows as **Not on gateway** instead of an empty pane.

See [Removing a declaration](../doc/c8y-connector-files.md#removing-a-declaration).
