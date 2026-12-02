# List manual

This is the detailed manual that the person and the AI both read. The person opens it with [Manual] in the plugin window of the AIC screen, and the AI reads it with `read_plugin_manual`. It came from the starter template, so the plugin maker rewrites it to fit this plugin. It can be up to 50,000 characters.

## What this screen is for

A list that puts named lines in order. Use it to write down short items that have an order, such as tasks or a shopping list.

## What the screen can do

| Feature | What the person does | What the AI does |
| --- | --- | --- |
| Add a line | Type a name in the box at the bottom and press [Add] | Adds it with `item.add`. Several lines go in one request |
| Rename a line | Press [Edit], change the name and press [Save] | Renames it with `item.update` |
| Change the order | Press [↑] or [↓] | Moves it with `item.move` |
| Delete a line | Press [Delete] | Asks the person first, then deletes it with `item.remove` |

## How to work together

1. The person says what they want to do, and the AI writes it down as lines.
2. The person fixes names and the order directly on the screen. The AI sees what the person changed the next time it reads.
3. The person deletes finished lines, or asks the AI to delete them.

## Where people get stuck

- A line id (such as `item1`) never changes. Renaming a line keeps it the same line.
- To point at a line made in the same request, use the `$name` you gave with `as`.

## Samples

The samples listed in the `samples` field of the manifest are records of works where this screen was really used. How to make a sample is in the manual and samples section of `aic plugin guide`.
