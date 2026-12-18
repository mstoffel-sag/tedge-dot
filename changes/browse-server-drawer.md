### Browse server in a drawer

**Add points**, **Browse server** now opens a bottom drawer on the device or library you are
editing, instead of the page *Create from namespace*. It has the tree and the points table of Add
device, so the same nodes give the same points, and **Add** writes them into the open file as one
edit.

- The drawer opens the newest namespace file of the device's server, or in a library, of a device
  that uses it. Others of the protocol, with their date in your time zone, are a click away, and
  **Upload** is in the drawer. On a gateway's tab, **Scan the device** and **Scan again** scan
  without leaving the tab, and keep what you ticked.
- What the device reads already, through its own points or a library's, is ticked and marked *On
  the device* or with the library's name, so it isn't added twice.
- Name new points before Add. Each row has a toggle per kind and a line of names per kind: the
  measurement's type, fragment and series, the alarm's type and condition, the event's type, and
  the parameter's set and key. Names the point sets itself are bold, the others gray. A click on a
  line opens the same fields as the point's drawer.
- **Preview** shows what Add creates in Cumulocity, nested as Cumulocity stores it, with the JSON
  of each kind.
- Change a point's ID or remove it in its row. What blocks Add, such as an ID used twice or a set
  name with a space, counts as *to fix*. A series two points write or an alarm without its limit is
  a warning. A click on either number shows only those rows.
- Ticking a folder above *Server* no longer takes the server's own diagnostics; tick *Server*
  itself for them.
- Browse, Browse server and Add device share one tree. It draws only the rows in view and works
  with the arrow keys, Home, End and Space, also with 200,000 nodes.
- **Create library** in the Namespaces list opens a new library in the editor with the drawer on
  that scan. It replaces *Create from namespace*, whose links now open the OT connectors page.
- A gateway's OT connectors tab no longer lists its namespace files below the files, as Browse
  server lists and scans them. The list stays on the OT connectors page.

The page's change of several points at once is gone. Settings for all points of a device, such as
the sampling interval, the cyclic read rate and the measurement type and fragment, are in Device
settings; a point's own settings are in its drawer.

See [Points from a namespace scan](https://github.com/thin-edge/tedge-dot/blob/main/doc/c8y-connector-files.md#points-from-a-namespace-scan).
