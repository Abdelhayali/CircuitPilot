`timescale 1ns/1ps
module gpio_tb;
  reg clk = 0, rst_n = 0, we = 0; reg [2:0] a = 0; reg [7:0] d = 0, pi = 0; wire [7:0] q, po, oe; wire irq; integer bad = 0;
  gpio dut (.clk(clk), .rst_n(rst_n), .we(we), .addr(a), .wdata(d), .rdata(q), .pin_i(pi), .pin_o(po), .pin_oe(oe), .irq(irq));
  always #10 clk = ~clk;
  task wr(input [2:0] x, input [7:0] v); begin @(negedge clk); a = x; d = v; we = 1; @(negedge clk); we = 0; end endtask
  task chk(input c, input [8*24:1] s); if (!c) begin bad = bad + 1; $display("FAIL: %0s", s); end endtask
  initial begin
    $dumpfile("waves.vcd"); $dumpvars(0, gpio_tb);
    #55 rst_n = 1; wr(0, 8'ha5); wr(1, 8'h0f); chk(po == 8'ha5 && oe == 8'h0f, "output or direction");
    wr(3, 8'h10); wr(4, 8'h20); pi = 8'h30; repeat (5) @(negedge clk); a = 2; #1 chk(q == 8'h30, "input"); chk(irq, "rising edge"); a = 5; #1 chk(q == 8'h10, "flag of pin 4");
    wr(5, 8'h10); @(negedge clk); chk(!irq, "clearing the flag"); pi = 0; repeat (5) @(negedge clk); a = 5; #1 chk(q == 8'h20, "falling edge");
    if (!bad) $display("PASS: output, input and both interrupt edges"); $finish;
  end
endmodule
