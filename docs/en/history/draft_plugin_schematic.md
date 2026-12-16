# Draft design for a circuit diagram plugin

> English translation of [the Korean original](../../ko/history/draft_plugin_schematic.md). The Korean file is the source.

Status: written on 2026-12-16. On the same day rawdev decided section 10 (the recommendation, with KiCad schematic export and a footprint field added). The first version is made in `plugins/rawdev-schematic/`.

## 0. Summary

- **Purpose.** This is a draft screen where the AI and the person look at the same circuit diagram and quickly settle the parts and the connections. It is not a PCB design tool or a simulator (section 1).
- **Storage.** The AI writes parts (R1, U1) and nets (VOUT, GND) as records. Positions need not be stored. The plugin does the placement and draws the wires (sections 3 and 5).
- **Checks.** It reports pins that are not connected, nets with only one pin, nets joined to different supplies, a source whose two ends are on the same net, and a circuit with no ground (section 4).
- **Export.** SVG, PNG, an HTML page that opens on its own, a SPICE netlist, a parts list CSV and a KiCad schematic (.kicad_sch) are in the first version (section 8).
- **The hard part.** A placement that is easy to read, where symbols do not overlap and wires run at right angles. Drawing supplies and ground as separate symbols instead of wires cuts the number of wires a lot (section 5).

## 1. Purpose and scope

1. **What it does.** You settle by talking which parts to use and where to connect them. Values (10k, 100n) and part references are settled too.
2. **What the person does.** Only looking, picking and sending what was picked. There are no tools to drag parts or draw wires. The person clicks one or more parts, pins, wires or nets and speaks, and the AI changes only those (the design principle of AIC plugins).
3. **What it does not do.** No circuit simulation, board layout, prices for a parts order or electrical safety review. Simulation is done in an outside program (ngspice, LTspice) with an exported SPICE netlist. The checks only look at connections and do not mean that the circuit works. The guide text says so too.
4. **How features are judged.** A feature goes in if it shortens the time from the person picking and speaking to a changed screen.

### An example of use

1. The person writes "Draw an LDO circuit that takes 5V down to 3.3V". The AI sends one `circuit.draw` (five parts, three nets).
2. The screen shows a regulator, two capacitors, and input and output terminals. Ground is drawn as a small ground symbol at each pin.
3. The person clicks the output capacitor C2 and sends "make it 10u, and add one 100n next to it". The AI gets the kind and value of C2 and the nets of its two pins (VOUT, GND).
4. The AI sends `part.set` and `part.add`. C3 is placed next to C2.
5. The person clicks the notice "Pin EN of U1 is not connected" in the corner of the screen and says "tie it to the input". The AI puts EN on VIN with `pin.connect`.

## 2. Tools compared

Before building, the tools below are checked and this section is filled with the results. For now it lists only what is known.

- **KiCad, EasyEDA, LTspice.** Editors where a person places symbols and draws wires. This plugin has no drawing tools. It makes the picture from the connections the AI wrote.
- **netlistsvg, schemdraw.** Tools that draw a circuit diagram from a netlist or from code. netlistsvg uses the ELK layout engine and is made for digital logic circuits. schemdraw is Python, and a person writes the drawing order as code. Neither goes into the plugin. Only their ideas about placement are used.
- **SPICE netlist.** One line is one part, with its name, nets and value, such as `R1 VIN VOUT 10k`. The format is short, so it goes into the first version.
- **KiCad schematic file (.kicad_sch).** The whole drawing of each symbol must be inside the file, and every part needs a position and a unique id. Making it is a large job. A KiCad netlist (.net) goes straight to board design and is much shorter. Which of the two to do is decided in the next version.

## 3. What is stored

### 3.1 Records

| Kind | id | Content |
|---|---|---|
| `part` | the part reference as it is (`R1`, `U3`) | `kind` (resistor, capacitor, chip and so on), `value` (text, for example `10k`), `footprint` (optional, the KiCad footprint name, for example `Resistor_SMD:R_0603_1608Metric`), `pins` (chip and connector only: pin number, name and the side it goes on), `at` (optional, grid position), `turn` (0, 90, 180, 270), `note` |
| `net` | set by the plugin, like `n1` | `name` (VOUT, GND), `pins` (`["R1.2", "C2.1", "U1.OUT"]`), `power` (for a supply or ground net, its voltage as text, for example `5V`, `0V`) |
| `output` | `ex1` | points to a file the screen made (SPICE, PNG). The same as in the floor plan plugin |

- **The part reference is the id.** So the same reference cannot exist twice. When the name changes, `part.rename` also fixes the pin lists of the nets.
- **A pin is on one net only.** If the same pin is on two nets, the operation is refused. If they must be the same net, use `net.merge`.
- **Wires are not stored.** Wires are computed from the nets each time. The AI and the person only need to look at the same list of nets, and moving a part never means fixing wires.
- **Why this way.** Storing wire segments (as KiCad does) suits a person who draws, but it is hard for the AI to get the segment positions right, and wires that break or overlap cause connection mistakes. When nets are stored, the connections cannot be wrong, and only the picture is left to get right.

### 3.2 Symbols

The symbols of the first version (all in one file, `src/symbols.js`):

- Passive parts: resistor, capacitor, capacitor-polarized, inductor, fuse, crystal
- Semiconductors: diode, led, zener, schottky, npn, pnp, nmos, pmos
- Supplies: voltage-source (DC), current-source, battery, power (a net name symbol, for example `5V`), ground
- Others: switch, push-button, connector (n pins), test-point
- Many pins: chip (a box, with pin names and sides written by the AI), opamp (a triangle with 5 pins)

An unknown kind is drawn like a chip, as a box with the kind name written in it. The pins of two-pin parts are numbered 1 and 2. Diodes also take the names `A` and `K`, and transistors take `B`, `C`, `E` and `G`, `D`, `S`.

### 3.3 Limits

300 parts, 500 nets, and 200 pins on one chip. Section 5.4 covers the 2 second limit.

## 4. Checks

The checks run after every operation, and the results come in the "what to look at" part of the answer and as notices on the screen. Errors (which block saving) and notices (saved anyway) are kept apart.

**Errors (the operation is refused)**

- A part or pin that does not exist is put on a net
- The same pin is on two nets
- The same net name exists twice

**Notices (drawn and only marked)**

- A pin that is not connected. If a chip pin has `nc: true`, it is not reported.
- A net with only one pin
- Different supplies (`5V` and `3.3V`, or a supply and ground) on one net. A joined net shows both names.
- Both ends of a voltage source or battery on the same net
- No ground net (it is needed for SPICE export)
- Both pins of a polarized part (a diode, a polarized capacitor) on the same net

**Whether to add a small calculation (section 10, decision 4).** Working out the DC voltages of the portion of the circuit with only resistors, voltage sources and current sources by node analysis, and writing them next to the nets, easily finishes within 2 seconds. Diodes and transistors are not included. The recommendation is to leave it out of the first version, so that checks that only look at connections are not confused with a claim that "the circuit is right".

## 5. Placement and wire routing

This is the hardest job in this plugin. Placement and drawing live in two files, `src/layout.js` and `src/draw.js`, and the logic and the screen use the same code (as in the flowchart plugin). They use no clock, random numbers or trigonometric functions, so QuickJS and the browser give the same result.

### 5.1 Fewer wires

- **Supplies and ground are not joined with wires.** A net with `power` is drawn with a small supply symbol or ground symbol at each pin. Real circuit diagrams often do this, and most long wires across the picture go away.
- **Nets with many pins or that go far are joined by name labels.** When a wire cannot avoid other symbols or gets too long, a net name label (`SDA`) is put at each end and no wire is drawn. Labels with the same name are read as connected.

### 5.2 Placement

1. **Columns follow the order in which the signal flows.** Starting from the input terminal and the supply, parts are placed from left to right along the nets, nearest first. A chip goes in the middle, and the two-pin parts on its pins go beside those pins (a capacitor stands upright between the pin and ground).
2. **Parts sit on a grid.** Every pin end lands on the grid (10 units). That makes it easy for wires to bend at right angles.
3. **The AI can set a position.** A part with `at` and `turn` is fixed there, and only the rest are placed automatically. If the person says "put C2 to the right of U1", the AI sends `part.move`.
4. **Nothing overlaps.** When the box of a symbol and its text (reference, value) overlaps another, it is pushed away.

### 5.3 Wire routing

- A shortest path search on the grid (A*) draws wires at right angles around symbols, with a penalty for each bend and for crossing other wires.
- When a net has three or more pins, the nearest pins are joined one after another into a tree, and a dot is put where the wire branches. Where wires only cross, there is no dot.
- First see whether the wire routing code of the flowchart plugin can be used as it is. The flowchart is a layered layout where wires leave from one side of a box, but in a circuit diagram pins are at fixed places, so there are many differences.

### 5.4 Speed

The biggest worry is whether the grid path search finishes within 2 seconds with 300 parts and 500 nets. Before building, it is measured inside QuickJS on synthetic circuits of 100, 200 and 300 parts. If it is too slow, there are two ways. The logic does only the placement and only the screen (the browser) draws the wires, or nets with long wires are turned into labels early. The choice is made after seeing the results.

## 6. The person's screen

- The picture uses the whole screen. There are only zoom, moving and seeing all of it.
- What can be clicked: parts, pins, wires (the whole net is picked), net labels and notices. Hold Shift to pick several. Drag over empty space to pick what is inside the box.
- When the picked things are sent, the AI gets text like this: "R3 (resistor 10k), pin 2 on net VOUT (U1.OUT, C2.1, R3.2)".
- Three icons at the top right: the list of notices (a folded panel), export (SVG, PNG, HTML, SPICE) and the manual.
- Moving the mouse over a net lights up all its wires and pins.

## 7. The AI's operations and what it reads

**Operations**

| Operation | What it does |
|---|---|
| `circuit.draw` | Writes parts and nets at once. For the first drawing and for big changes |
| `part.add`, `part.set`, `part.remove`, `part.rename`, `part.move` | One part at a time. remove also takes its pins off the nets |
| `pin.connect`, `pin.disconnect` | Puts a pin on a net or takes it off. A net name that does not exist makes a new net |
| `net.rename`, `net.merge`, `net.set` | Net name, joining nets, supply mark |
| `output.add`, `output.remove` | The same as in the floor plan plugin |

**What it reads**

- `read_concept`: the list of parts (reference, kind, value), the list of nets (name, pins) and the notices. When there are many parts, only the list of nets is given.
- Views of `read_content`: `spice` (the netlist text) and `bom` (the parts list grouped by kind and value).
- `renderOutput`: `svg`, `html`.

**Importing.** Drawing from a SPICE netlist (`circuit.import`) is left for the next version. The rules for finding the part kind (R, C, L, D, Q, M, V, I, X) are simple, but how much of subcircuits (.subckt) and model lines to accept must be decided.

## 8. Other works and files

- The SPICE netlist (`.cir`) is made by the screen and put into the work as a file. Whether it opens in ngspice with `.op` added is tested.
- The parts list (`.csv`) is grouped by reference, value and footprint.
- The KiCad schematic (`.kicad_sch`) writes the part positions and wire segments made by the placement code as they are. The symbols go into `lib_symbols` inside the file, so it opens without KiCad's symbol libraries. Pin ends match the KiCad grid (1.27mm). Supply and ground nets are written as KiCad power symbols, and nets drawn with labels as KiCad net labels. If a part has a footprint, it goes into the part's Footprint property. If not, it is left empty, to be chosen with KiCad's footprint picker.
- PNG is made by the screen from the SVG.
- It goes into HTML Slides and HTML Design as SVG.

## 9. First version

- The records of section 3, the symbols of section 3.2, the checks of section 4 (without the DC calculation), the placement and wire routing of section 5, the screen of section 6 and the operations of section 7.
- Export: SVG, PNG, HTML, SPICE netlist, parts list CSV and KiCad schematic.
- Next version: KiCad netlist, SPICE import, several sheets, bus wires and the DC calculation.

## 10. Decided (rawdev, 2026-12-16)

1. **The plugin id is `rawdev.schematic`.** It is a personal plugin in `plugins/rawdev-schematic/`. It does not go into the install package.
2. **Only nets are stored, not wires (section 3.1).** The shape of a wire carries no electrical information and is only there for reading. Simulation and board design use only the nets.
3. **Supplies and ground are drawn as symbols instead of wires (section 5.1).**
4. **The DC calculation is left out of the first version (section 4).**
5. **KiCad schematic (.kicad_sch) export is in the first version.** Without it, a person who makes a board would have to draw the circuit again in KiCad. The placement code already makes the positions and wire segments, so the job is smaller than it looks.
6. **Parts have an optional `footprint` field from the start.** That way the stored data does not have to change when the link to board design grows later.
7. **The screen title is "Circuit Diagram".**

## 11. Built and checked (2026-12-16)

- `plugins/rawdev-schematic/` 0.1.0. Differences from the design: the core sets record ids, so the part reference (R1) is in `ref` in the content, and the same reference is refused by the operation. Net pins are written as "R1.2". `part.move` got `beside`, which places a part beside a pin.
- 50 tests, the type check, the build, `aic plugin pack` (94,738 bytes, no warnings) and a screen check with a temporary core and Edge passed.
- Times in the isolated runner (100, 200, 300 parts): drawing 66, 179, 359ms, SVG 184, 338, 498ms, KiCad file 250, 490, 713ms. The work limit of wire routing is 80,000 cells, and a net over it becomes labels.
- A voltage divider netlist was run in ngspice 47, and it matched the value worked out by hand (6.103V).
- With kicad-cli of KiCad 10.0.8, the test circuits (LDO, 555, 300 parts, every symbol) were opened, and all nets were the same (also in the file KiCad saved again). The ERC errors are one `power_pin_not_driven` for each supply net. The circuit data has no electrical type for pins, so every pin is passive. Adding PWR_FLAG in KiCad makes them go away.
- What does not carry over to KiCad: the names of nets drawn with wires (KiCad names them like `Net-(J1-VIN)`). The kicad view of `read_content` goes up to about 80 parts because of the 200,000 character limit. The file format version is 20260306, so KiCad 9 and older are expected not to open it, but this was not checked.
- Not checked: opening in the KiCad desktop program and passing on to PCB, putting it into the desktop app or an installed AIC, dark mode and touch input.
- Next candidates: labels on nets drawn with wires so the names carry over, a PWR_FLAG option, electrical types for pins, a way for the AI to get the KiCad file of a large circuit, and the placement of parts that touch only supplies (BT1 of the 555).

### 0.1.1 (2026-12-16)

Four weak points of the placement were fixed. rawdev saw them in a real work drawn with 0.1.0: a circuit that turns USB 5V into 3.3V for an ATtiny85 (`ATTINY` in `samples.ts`). The changes are in `src/layout.js` and in the operations, checks and read text. `dataVersion` stays 1.

- A capacitor that touches only supplies is placed upright beside the chip pin it serves (supply on top, ground below), not in the bottom row. One of 1 uF or more goes to a pin of the regulator, and a smaller one goes to a supply pin of another chip. Capacitors for the same pin are placed side by side. A battery or supply that touches only supplies is placed left of the group of parts that uses it.
- `beside` of `part.move` no longer stores the position of that moment as `at`. It stores the pin (`"U1.3"`). When the part of that pin moves, the part follows it, and the read text says "beside U1.VIN". The `at` of 0.1.0 is still read. If that part or pin is gone, the drawing places the part by itself and gives a notice (`beside_gone`). When a part is renamed, `beside` changes with it.
- When a fixed part is the trunk of a signal net, its whole group moves with it and the other groups are placed out of its way. In ATTINY, with U1 fixed at [34, 8] and U2 at [30, 34], wire length and crossings went from 262 and 6 to 55 and 0 (the same as when everything is placed by itself).
- When two pins of the same net face each other and their supply symbols overlap, one is turned to the side or the name is written only once. A test checks that nothing overlaps when the pin ends are 1 to 6 steps apart. Pin ends that touch (0 steps) were not fixed, because the parts are then right against each other.
- 55 tests, the type check, the build and `aic plugin pack` (105,464 bytes) passed. The KiCad 10.0.8 check added ATTINY and the fixed ATTINY, and the nets were the same in all six circuits.
