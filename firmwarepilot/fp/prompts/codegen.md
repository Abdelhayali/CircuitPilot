Write the firmware for this board.

Goal: {goal}

Plan (JSON):
{plan}

Knowledge base entries for the parts on the board:
{knowledge}

The project as the template generator made it. It already compiles in most cases; treat it as the starting point:
{files}

What to do:
1. Make `src/main.cpp` do what the goal asks. The template streams every data source at its rate. Add what the goal needs beyond that (for example a heart-rate value next to raw ECG, a battery reading, sleeping between samples), and keep the frame format unless the goal needs another one.
2. Write a driver in `include/drivers/` for each part in `needs_driver` below, following the driver layout of the existing ones, and use it in `main.cpp` and in `selftest.cpp`.
3. Make `src/selftest.cpp` check each of those parts too.

Parts that still need a driver:
{needs_driver}

Return only the files you changed or added.
