The project does not build. Fix it.

Board: {board}
Build environment that failed: {env}
Attempt {attempt} of {max_attempts}.

Compiler errors:
{errors}

The files the errors point at, and the headers they include:
{files}

Fix the cause of each error. Keep the layout rules of the project (PIN_ names only, drivers through the HAL). If an error comes from an API that this MCU's Arduino core does not have, use the call that core does have; `include/hal.h` is the place for anything that differs between cores.

Return only the files you changed.
