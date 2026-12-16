# Circuit Diagram

Circuit diagrams for AiCommunicator (AIC). It is a draft for talking about a circuit, not a simulator and not a PCB tool: the AI writes the parts and which pins are connected, the drawing places the parts and draws the wires, you pick a part, a pin or a wire and say what should change. The AI then changes only that.

A personal plugin by rawdev. It is not one of the official AIC plugins and is installed separately from the plugin site.

## On the screen

- Click a part or the end of a pin to pick it. Click a wire, a supply symbol or a net label to pick the whole net.
- Shift or Ctrl and click adds or takes away. Drag over empty space to pick several parts. Esc clears.
- Move the mouse over a wire to light up its whole net.
- The wheel zooms, and dragging with the right button moves the drawing. Double-click empty space to see all of it.
- At the top right are what to look at, export, and how to use the screen.

You cannot draw or drag things on the screen. Tell the AI what you want, and it makes the change.

## What the AI does

The AI writes parts and nets. A net is a list of connected pins, such as VOUT: U1.OUT, C2.1, R3.2. Supplies and ground are nets with a voltage and are drawn with supply symbols. After each change the plugin lists what to look at, such as a pin that is not connected or two supplies joined.

The checks only look at connections. They do not compute voltages or currents and do not check part ratings.

## Files

- SVG, PNG and an HTML page.
- A SPICE netlist (`.cir`) for ngspice or LTspice.
- A parts list (`.csv`) grouped by kind, value and footprint.
- A KiCad 10 schematic (`.kicad_sch`) placed like the drawing, with the symbols inside the file. All pins are passive, so KiCad's electrical rules check says the supply nets are not driven until you add a power flag.

## Limits

300 parts, 500 nets, 200 pins on a part and 1,000 pins on a net. One sheet. In large circuits some long nets get name labels instead of wires.

## Build and test

`npm ci` in the repository, then `node build.mjs`, `npm test` and `npm run types` in this folder. `check/screen.check.mts` opens the screen in a real browser. `npm run check:kicad` opens the KiCad files of the sample circuits in KiCad 10 (`kicad-cli`, skipped when it is not installed) and compares its netlist with the plugin's nets. Run the build before you pack or publish.

The placement and drawing code (`src/symbols.js`, `src/layout.js`, `src/draw.js`) is shared by the logic and the screen. `build.mjs` copies it into `ui/index.html`, and a test checks that both copies are the same.
