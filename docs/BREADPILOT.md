# BreadPilot guide

[Back to the README](../README.md)

BreadPilot turns the open schematic into a 3D breadboard and leads you through building it, one part or wire at a time.

![Step 15: a resistor, with its two holes marked](media/breadpilot.jpg)

## Build your circuit

1. Open your design and press **Tools → BreadPilot**.
2. Open **Parts to buy** and collect the parts.
3. In **Build**, press **Start**. The part or wire of the step lights up, and its holes are marked in green with their
   names (row letter and column number, as printed on the breadboard).
4. Put it in, then press **Done, next** (or the right arrow key). **Back** goes one step back.
5. The battery or supply comes last, after a check with a multimeter.

The step where you stop is saved with the design. When you change the schematic the holes can change, so the steps
start again and BreadPilot tells you.

Drag to turn the view, right-drag or Shift-drag to move it, scroll to zoom. Point at a part to see its holes. Click a
part to go to its step. **From above** looks straight down, **Finished** shows the whole circuit.

## The other tabs

- **Parts to buy**: quantities, and which through-hole part or adapter board replaces a surface-mount part. You can save
  the list as CSV, or save the build guide: one page to print, with a picture for every step.
- **Check**: the result of the comparison with the schematic, things to know before you build, and a table of the holes
  that must beep with each other on a multimeter. It also has two tests of the real board:
  - **Test with the microcontroller** makes an Arduino program that tries every part the microcontroller can reach: LEDs, buttons,
    buzzers, transistors, I2C chips, and the voltage at analog pins compared with the simulated one. It prints PASS or FAIL.
    Pins without a test are listed with the reason.
  - **Check with the camera** sends a photo of your board and the drawing to the AI model you have selected, and lists possible
    mistakes with their step. It needs a model that can read pictures. It can miss mistakes, so use the multimeter before you
    switch on. The photo goes to the provider of that model.
- **Arrange**: choose the breadboard size, try another arrangement, or leave parts out.

## How it works

- Chips and modules go across the channel, small parts go in the rows, and the supply rails carry ground and the two
  supplies with the most connections. Wires are coloured by net.
- After the placement, the connections are worked out again from the metal strips, the wires and the legs, and compared
  with the schematic. A missing connection or a short is shown before you build.
- A design gives the same breadboard on every PC.

## Limits

- Small chips need an adapter board. The tool names the package, not a product.
- The leg order of transistors and regulators is the usual one for the named part. Compare it with your datasheet.
- A breadboard is not good for fast signals. Above about 10 MHz the circuit can behave differently from a PCB.
- The drawing of a module shows its size and pins, not its real look.
- The 3D picture needs an internet connection the first time (three.js). The steps work without it.
