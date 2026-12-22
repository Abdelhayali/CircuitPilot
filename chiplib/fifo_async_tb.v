`timescale 1ns/1ps
module fifo_async_tb;
  reg wc = 0, rc = 0, rst_n = 0, wr = 0, rd = 0; reg [7:0] d = 0; wire [7:0] q; wire full, empty; integer in = 0, out = 0, bad = 0, nf = 0, half = 17;
  fifo_async dut (.wclk(wc), .wrst_n(rst_n), .wr(wr), .wdata(d), .full(full), .rclk(rc), .rrst_n(rst_n), .rd(rd), .rdata(q), .empty(empty));
  always #10 wc = ~wc;
  always #half rc = ~rc;
  always @(negedge wc) if (rst_n) begin d = in * 3 + 9; wr = 1; #1 if (full) nf = nf + 1; else in = in + 1; end
  always @(negedge rc) if (rst_n) begin rd = 1; #1 if (!empty) begin if (q !== ((out * 3 + 9) & 8'hff)) bad = bad + 1; out = out + 1; end end
  initial begin
    $dumpfile("waves.vcd"); $dumpvars(0, fifo_async_tb); #55 rst_n = 1;
    #20000 half = 3; #20000;
    if (!bad && out > 1200 && nf > 0) $display("PASS: %0d bytes in order from a slow to a fast clock and back", out); else $display("FAIL: %0d wrong of %0d, full %0d times", bad, out, nf);
    $finish;
  end
endmodule
