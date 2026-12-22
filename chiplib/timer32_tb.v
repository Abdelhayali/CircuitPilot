`timescale 1ns/1ps
module timer32_tb;
  reg clk = 0, rst_n = 0, en = 0, ack = 0, cap = 0; wire [31:0] c, cv; wire irq, cf; integer t0, t1, bad = 0;
  timer32 dut (.clk(clk), .rst_n(rst_n), .en(en), .repeat_on(1'b1), .prescale(8'd3), .compare(32'd9), .clear(1'b0), .irq_ack(ack), .capture_pin(cap), .count(c), .irq(irq), .captured(cv), .capture_flag(cf));
  always #10 clk = ~clk;
  initial begin
    $dumpfile("waves.vcd"); $dumpvars(0, timer32_tb);
    #55 rst_n = 1; @(negedge clk) en = 1;
    @(posedge irq) t0 = $time; @(negedge clk) ack = 1; @(negedge clk) ack = 0; if (irq) bad = bad + 1;
    @(posedge irq) t1 = $time; if (t1 - t0 != 800) begin bad = bad + 1; $display("FAIL: %0d ns between interrupts", t1 - t0); end   // 4 x 10 clocks of 20 ns
    wait (c == 5); @(negedge clk) cap = 1; repeat (4) @(negedge clk); if (!cf || cv < 5 || cv > 6) begin bad = bad + 1; $display("FAIL: captured %0d", cv); end
    if (!bad) $display("PASS: interrupt every 40 clocks, and a capture"); $finish;
  end
endmodule
