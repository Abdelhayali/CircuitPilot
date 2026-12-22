`timescale 1ns/1ps
module watchdog_tb;
  reg clk = 0, rst_n = 0, we = 0; reg [7:0] d = 0; wire r, b; integer i, low = 0, bad = 0;
  watchdog dut (.clk(clk), .rst_n(rst_n), .en(1'b1), .timeout(24'd100), .we(we), .wdata(d), .sys_rst_n(r), .bitten(b));
  always #10 clk = ~clk;
  task wr(input [7:0] v); begin @(negedge clk); d = v; we = 1; @(negedge clk); we = 0; end endtask
  initial begin
    $dumpfile("waves.vcd"); $dumpvars(0, watchdog_tb);
    #55 rst_n = 1;
    for (i = 0; i < 10; i = i + 1) begin repeat (60) @(negedge clk); wr(8'h55); wr(8'haa); if (!r || b) bad = bad + 1; end
    if (bad) $display("FAIL: reset although the software called");
    for (i = 0; i < 60; i = i + 1) begin wr(8'haa); if (!r) low = low + 1; end      // wrong order: does not count
    if (!b || low == 0) begin bad = bad + 1; $display("FAIL: no reset after the time ran out"); end
    if (!r) repeat (20) @(negedge clk);
    if (!r) begin bad = bad + 1; $display("FAIL: the reset stays on"); end
    if (!bad) $display("PASS: quiet while served, resets when it is not"); $finish;
  end
endmodule
