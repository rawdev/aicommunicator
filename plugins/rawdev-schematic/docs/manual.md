# Circuit Diagram manual

You and the AI read this manual together. You open it with [Manual] in the plugin window of the AIC screen, and the AI reads it with `read_plugin_manual`.

This is a personal plugin by rawdev. It is not one of the official AIC plugins.

## What this screen does

It shows a circuit diagram that you and the AI talk about. The AI writes the parts and which pins are connected. The drawing places the parts and draws the wires by itself. You look at it, click a part, a pin or a wire, and say what should change. The AI changes only that.

It is a draft for talking about a circuit. It is not a simulator and not a PCB tool.

Use it when:

- you want to sketch a circuit with the AI and see it drawn
- you want to ask about one part or one connection and point at it
- you need a netlist to simulate elsewhere, or a parts list to order from

Something else fits better when:

- you need to simulate the circuit. Save the SPICE netlist and open it in ngspice or LTspice.
- you need a board layout. Save the KiCad schematic and go on in KiCad, or use another PCB tool.
- you need a drawing laid out by hand to the last line. The drawing here is made by rules, not by you.

**The checks only look at connections.** They find a pin that is not connected, two supplies joined and similar things. They do not compute voltages or currents and do not check part ratings. A circuit without marks is not a circuit that works.

## What a circuit is made of

| Thing | What it is | Id |
|---|---|---|
| Part | One component, such as a resistor or a chip. It has a reference such as R1, a kind, a value, and maybe a footprint | `pt1`, `pt2`, ... |
| Pin | One end of a part, such as R1.2 or U1.OUT. Two-pin parts have pins 1 and 2 | the part id and the pin number |
| Net | A list of pins that are connected, such as VOUT: U1.OUT, C2.1, R1.1 | `n1`, `n2`, ... |
| Supply | A net with a voltage, such as VCC at 5V. 0V is ground | a net id |
| Saved file | A netlist or parts list you exported | `ex1`, `ex2`, ... |

The parts have no place in the work. The drawing works out where they go each time. Only a part the AI placed with `part.move` keeps its place: fixed at a grid point, or beside a pin of another part.

A pin is on one net only. Supplies and ground are not parts. They are nets with a voltage, and the drawing puts a supply symbol at each of their pins instead of a wire.

### Kinds of parts

| Kind | Pins |
|---|---|
| `resistor`, `capacitor`, `inductor`, `fuse`, `crystal`, `switch`, `push-button` | 1, 2 |
| `capacitor-polarized`, `battery`, `voltage-source`, `current-source` | 1 (+), 2 (-) |
| `diode`, `led`, `zener`, `schottky` | 1 (A), 2 (K) |
| `npn`, `pnp` | 1 (B), 2 (C), 3 (E) |
| `nmos`, `pmos` | 1 (G), 2 (D), 3 (S) |
| `opamp` | 1 (+), 2 (-), 3 (OUT), 4 (V+), 5 (V-) |
| `test-point` | 1 |
| `chip`, `connector` | the pins the AI lists, with names and a side |

Any other kind, such as `relay` or `transformer`, is drawn as a box with the kind written in it. Its pins are listed like a chip's. Common other names are understood: `electrolytic` is `capacitor-polarized`, `npn-transistor` is `npn`, `n-mosfet` is `nmos`.

## The screen

The drawing fills the screen. At the top are the box to tell the AI and three icons:

- the triangle lists what to look at (the notices). A number on it says how many there are.
- the arrow exports files.
- the book shows how to use the screen.

You cannot draw or drag things on the screen. Tell the AI what you want, and it makes the change.

### Mouse, touch and keyboard

| To do this | Do this |
|---|---|
| Pick a part | Click it |
| Pick a pin | Click the end of the pin |
| Pick a net | Click a wire, a supply symbol, a net label or a junction dot. The whole net is picked |
| Pick more, or take one away | Hold Shift or Ctrl and click |
| Pick several parts | Drag over empty space. The parts whose middle is in the box are picked |
| See a whole net | Move the mouse over a wire or a pin. All its wires and pins light up |
| Zoom | The wheel, or + and - |
| Move the drawing | Drag with the right or middle button, or use the arrow keys |
| See all of it | Double-click empty space, or press 0 |
| Clear | Click empty space, or press Esc |
| Undo and redo | Ctrl+Z and Ctrl+Y |

On a touch screen, tap to pick, drag with one finger to move and pinch with two fingers to zoom.

## What you do and what the AI does

| You | The AI |
|---|---|
| Say what circuit you want | Writes all parts and nets with `circuit.draw` |
| Pick a part and say "4.7k instead" | Changes the value with `part.set` |
| Pick a pin and say "this goes to ground" | Moves the pin with `pin.connect` |
| Say "add a 100n capacitor at the supply" | Adds it with `part.add` and its `connect` |
| Pick two nets and say "these are the same" | Joins them with `net.merge` |
| Ask whether the circuit works | Explains the circuit, and says that the checks only look at connections |

All operations: `circuit.draw`, `part.add`, `part.set`, `part.remove`, `part.rename`, `part.move`, `pin.connect`, `pin.disconnect`, `net.rename`, `net.merge`, `net.set`, `output.add`, `output.remove`.

A change that cannot be is refused, and nothing changes. The answer says why and what to do instead. For example, a pin that is already on another net is refused with a hint to use `pin.disconnect` first or `net.merge`.

## Picking and saying

When you pick something, its name appears in the box at the top, such as "R1 (resistor 1k)" or "U1 pin 2 (VOUT) on VOUT". Write what should change and press Enter or Send.

The AI then reads exactly what you picked, with the connections. For a pin it reads a line like this:

`R1 (resistor 1k, pt5), pin 2 on net LED (R1.2, D1.A)`

For a net it reads all the pins on it. For a part it reads every pin and the net it is on. If something you picked is removed before the AI reads it, the AI is told so.

## What the notices mean

After each change, the plugin looks at the connections. What it finds is shown as an orange box around the part and a round mark, and is listed under the triangle. The AI gets the same list in the answer of its change, under "New to look at".

| Notice | What it means |
|---|---|
| R9 is not connected to anything | No pin of the part is on a net |
| U1 pin 5 (CTRL) is not connected | Some pins are open. If that is on purpose, the AI marks them with `nc` and the notice goes away |
| Net N1 has only one pin | A net with one pin connects nothing |
| Net VCC joins different supplies | Two nets with different voltages were joined |
| BT1 has both ends on VCC, which shorts it | Both ends of a source are on the same net |
| R1 has all its pins on GND, so it does nothing | Every pin of a part is on one net |
| There is no ground net | No net is marked 0V |
| C2 is set to go beside U5.2, but there is no part U5 now, so the drawing places C2 by itself | The part the AI placed C2 beside was removed, or lost that pin. C2 goes back to where the drawing puts it |

Click a mark or a line in the list to pick what it is about, then tell the AI what to do.

## How the drawing is made

The drawing follows rules so that the same circuit always looks the same:

- Pin ends sit on a grid of 1.27 mm (50 mil), as in KiCad.
- The part with the most connections, or the input connector, goes in the middle. The signal flows from left to right.
- Capacitors and resistors that go from a net to a supply hang under or over the pin they belong to.
- A capacitor that touches only supplies stands beside the chip pin it serves, supply on top and ground below. A large one (1 uF and up) goes to a regulator pin, a small one to the supply pin of another chip. A battery or source that only feeds supplies stands at the left of the circuit it feeds.
- Parts that touch nothing at all go in a row at the bottom.
- Supplies and ground get a symbol at each pin instead of wires.
- Wires run on the grid with few bends and few crossings. A dot shows where three or more wires meet.
- A net that is very long, or that the drawing cannot route, gets a name label at each pin instead of wires. Pins with the same label are connected.

If you want a part in a certain place, ask the AI. It can place a part beside a pin of another part (`part.move` with `beside`), and the part then stays beside that pin wherever the other part goes. It can also fix a part at a grid place (`at`), turn it, or free it again. When a part on a signal path is fixed, the parts connected to it move with it, so they stay close.

## Files

The arrow at the top exports:

- an SVG or PNG picture, or an HTML page that opens in any browser
- a SPICE netlist (`circuit.cir`). Ground is node 0. Parts that have no SPICE form, such as connectors and switches, are written as comments. Diodes, transistors and chips need their `.model` or `.subckt` lines, which the file lists at the end
- a parts list (`parts.csv`), one line for each kind, value and footprint
- a KiCad 10 schematic (`circuit.kicad_sch`), placed like the drawing

The files go into the work folder, and the netlist, parts list and KiCad schematic are kept in the work as saved files. They are copies and do not follow later changes. Export again after a change.

The AI can read the same netlist and parts list with `read_content` and the view `{ "as": "spice" }` or `{ "as": "bom" }`, and look at the drawing with `read_image`. The view `{ "marks": true }` adds the orange boxes. The view `{ "as": "kicad" }` gives the KiCad file when it fits in one read (200,000 characters, about 80 parts). For a larger circuit, save it from the export menu.

### The KiCad schematic

The file opens in KiCad 10 without any of your symbol libraries, because every symbol it uses is written inside it. One grid step of the drawing is 1.27 mm, so pins and wires sit on KiCad's grid.

- Each part keeps its reference, value and footprint, and chips and connectors keep their pin numbers and names. A part without a value shows no value, and its kind is kept as a hidden value.
- Supplies and ground are KiCad power symbols named after the net. Nets drawn with name labels get KiCad labels. A net drawn with wires carries no name into KiCad, which names it after one of its pins, such as `Net-(U1-OUT)`. The SPICE netlist keeps the net names.
- A pin marked as unused (`nc`) gets a no-connect flag.
- All pins are passive, because the circuit does not say which pin drives which. KiCad's electrical rules check therefore reports that the supply pins are not driven. Add a power flag (`PWR_FLAG`) to each supply in KiCad, or set the pin types there.
- KiCad also warns that the symbol library `aic_schematic` is not in its table, because the symbols are only inside the file. For KiCad to find a footprint, the footprint must be a KiCad name such as `Resistor_SMD:R_0603_1608Metric`, not `0603`.
- KiCad reads names with square or curly brackets as buses, so a net such as `D[0..7]` is written as `D(0..7)`.
- The same circuit always gives the same file, so two exports can be compared line by line.

## Examples for the AI

These operations run one after another on an empty circuit.

Draw a 5V to 3.3V supply with an LDO regulator and a power LED:

```json
{ "op": "circuit.draw", "input": {
  "parts": [
    { "ref": "J1", "kind": "connector", "value": "5V in", "pins": ["VIN", "GND"] },
    { "ref": "U1", "kind": "chip", "value": "AMS1117-3.3", "footprint": "SOT-223", "pins": [{ "n": "3", "name": "VIN", "side": "left" }, { "n": "2", "name": "VOUT", "side": "right" }, { "n": "1", "name": "GND", "side": "bottom" }] },
    { "ref": "C1", "kind": "capacitor", "value": "10u", "footprint": "0805" },
    { "ref": "C2", "kind": "capacitor-polarized", "value": "22u", "footprint": "1206" },
    { "ref": "R1", "kind": "resistor", "value": "1k", "footprint": "0603" },
    { "ref": "D1", "kind": "led", "value": "green", "footprint": "0603" },
    { "ref": "J2", "kind": "connector", "value": "3.3V out", "pins": ["VOUT", "GND"] }
  ],
  "nets": [
    { "name": "VIN", "pins": ["J1.VIN", "U1.VIN", "C1.1"] },
    { "name": "VOUT", "pins": ["U1.VOUT", "C2.+", "R1.1", "J2.VOUT"] },
    { "name": "LED", "pins": ["R1.2", "D1.A"] },
    { "name": "GND", "power": "0V", "pins": ["J1.GND", "U1.GND", "C1.2", "C2.-", "D1.K", "J2.GND"] }
  ]
} }
```

Add a 100n capacitor at the output and connect it in the same step:

```json
{ "op": "part.add", "input": { "ref": "C3", "kind": "capacitor", "value": "100n", "footprint": "0603", "connect": { "1": "VOUT", "2": "GND" } } }
```

The person picked R1 and asked for a dimmer LED:

```json
{ "op": "part.set", "input": { "part": "R1", "value": "2.2k" } }
```

Give the LED net a clearer name:

```json
{ "op": "net.rename", "input": { "net": "LED", "to": "LED_A" } }
```

Place the new capacitor right beside the regulator output, as the person asked. It stays there when the regulator moves:

```json
{ "op": "part.move", "input": { "part": "C3", "beside": "U1.VOUT" } }
```

To start again with another circuit, `circuit.draw` takes `"replace": true`. Without it, a second `circuit.draw` is refused so that nothing is lost by mistake.

## When you get stuck

- **The AI's change was refused.** Nothing changed. The answer says why, such as a pin that is already on another net or a reference that is taken. The AI can fix the request and send it again.
- **A notice stays after the fix.** The notice may be about another pin of the same part. Click the mark to see which.
- **A wire takes a long way round, or a net shows labels instead of wires.** The drawing keeps wires from crossing parts and other wires. Ask the AI to place a part beside a pin with `part.move`, or accept the labels: pins with the same label are connected.
- **The drawing moved after a change.** The parts are placed again after each change. Ask the AI to fix the parts that should stay.
- **I cannot send.** While the AI or another window holds the work, you can look and pick but not send. The box says so.
- **Export says AIC is too old.** The netlist and parts list need a newer AIC. Update AIC. The picture and HTML page still work.

## Limits

300 parts, 500 nets, 200 pins on one part, 1,000 pins on one net and 30 saved files. References are up to 16 letters and digits, starting with a letter, such as R1 or U12. Net names have no spaces, commas or quotes.

In large circuits the drawing spends a fixed amount of work on wires. Nets that do not get wires within it get labels, and the drawing stays the same each time.

The drawing has one sheet. Buses, hierarchical sheets, importing a SPICE netlist and DC calculation are not in this version.
