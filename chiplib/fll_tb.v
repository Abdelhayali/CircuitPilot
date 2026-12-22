// The oscillator is a model here: 30 MHz + 3.3 MHz per step at first, then 12 percent slower, as when the chip gets warm.
`timescale 1ns/1ps
module fll_tb;
  reg clk = 0, rst_n = 1, en = 0, osc = 0; wire [5:0] code; wire lk, v, oe; wire [15:0] c; real drift = 1.0, f; integer bad = 0, t0; integer tgt = 1400;
  fll dut (.clk(clk), .rst_n(rst_n), .en(en), .osc(osc), .gate(16'd100), .target(tgt[15:0]), .tolerance(8'd20), .code(code), .locked(lk), .count(c), .valid(v), .osc_en(oe));
  always #50 clk = ~clk;                                      // 10 MHz reference
  real fo;
  initial begin #130; forever begin fo = (30.0 + 3.3 * code) * drift; #(500.0 / fo) osc = oe ? ~osc : 1'b0; end end
  initial begin #2000000 $display("FAIL: no lock, code %0d, count %0d", code, c); $finish; end
  task check(input real want); begin f = (30.0 + 3.3 * code) * drift; if (!lk || f > want + 2.5 || f < want - 2.5) begin bad = bad + 1; $display("FAIL: %0.1f MHz (locked %b), wanted %0.1f", f, lk, want); end else $display("  locked at %0.1f MHz with code %0d", f, code); end endtask
  initial begin
    $dumpfile("waves.vcd"); $dumpvars(0, fll_tb); #20 rst_n = 0; #100 rst_n = 1; #200 en = 1; t0 = $time;
    wait (lk); $display("  locked after %0d us", ($time - t0) / 1000); check(140.0);
    drift = 0.88; #200000 check(140.0);
    tgt = 1000; #400000 check(100.0);
    if (!bad) $display("PASS: finds 140 MHz, follows a drift of 12 percent, and changes to 100 MHz"); $finish;
  end
endmodule
