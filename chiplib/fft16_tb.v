`timescale 1ns/1ps
module fft16_tb;
  reg clk = 0, rst_n = 0, wr = 0, st = 0; reg [3:0] wa = 0, ra = 0; reg signed [15:0] a = 0, b = 0; wire dn, busy; wire signed [15:0] p, q; reg signed [15:0] xr [0:15], xi [0:15]; integer n, i, k; real sr, si, w, e, worst = 0; reg [31:0] s = 21;
  fft16 dut (.clk(clk), .rst_n(rst_n), .wr(wr), .waddr(wa), .wre(a), .wim(b), .start(st), .done(dn), .busy(busy), .raddr(ra), .rre(p), .rim(q));
  always #10 clk = ~clk;
  initial begin
    $dumpfile("waves.vcd"); $dumpvars(0, fft16_tb); #55 rst_n = 1;
    for (n = 0; n < 6; n = n + 1) begin
      for (i = 0; i < 16; i = i + 1) begin s = s * 1103515245 + 12345; xr[i] = n == 0 ? 20000 * $cos(6.283185307 * 3 * i / 16) : $signed(s[31:16]) / 2; xi[i] = n == 0 ? 0 : $signed(s[23:8]) / 2; @(negedge clk); wr = 1; wa = i; a = xr[i]; b = xi[i]; end
      @(negedge clk); wr = 0; st = 1; @(negedge clk); st = 0; @(posedge dn);
      for (k = 0; k < 16; k = k + 1) begin
        sr = 0; si = 0; for (i = 0; i < 16; i = i + 1) begin w = -6.283185307 * i * k / 16; sr = sr + xr[i] * $cos(w) - xi[i] * $sin(w); si = si + xr[i] * $sin(w) + xi[i] * $cos(w); end
        ra = k; #1 e = p - sr / 16; if (e < 0) e = -e; if (e > worst) worst = e; e = q - si / 16; if (e < 0) e = -e; if (e > worst) worst = e;
      end
    end
    if (worst < 4) $display("PASS: 6 transforms, largest error %0.1f of 32768", worst); else $display("FAIL: largest error %0.1f", worst); $finish;
  end
endmodule
