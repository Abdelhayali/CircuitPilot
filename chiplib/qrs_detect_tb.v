// An artificial ECG with P, QRS and T waves, breathing drift and noise: 12 beats with changing distance.
`timescale 1ns/1ps
module qrs_detect_tb;
  reg clk = 0, rst_n = 0, iv = 0; reg signed [11:0] x = 0; wire bt; wire [11:0] rr; integer k, b, len, n = 0, bad = 0, prev = 0; real v; reg [31:0] s = 8;
  qrs_detect dut (.clk(clk), .rst_n(rst_n), .in_valid(iv), .ecg(x), .quiet(8'd50), .beat(bt), .rr(rr));
  always #10 clk = ~clk;
  always @(posedge clk) if (bt) begin n = n + 1; if (n > 2 && (rr + 6 < prev || rr > prev + 6)) begin bad = bad + 1; $display("FAIL: beat %0d after %0d samples, expected %0d", n, rr, prev); end end
  function real bump(input real t, c, w); bump = $exp(-((t - c) / w) * ((t - c) / w)); endfunction
  initial begin
    $dumpfile("waves.vcd"); $dumpvars(0, qrs_detect_tb); #55 rst_n = 1;
    for (b = 0; b < 12; b = b + 1) begin                      // 250 samples per second
      len = 180 + (b * 37) % 60;
      for (k = 0; k < len; k = k + 1) begin
        s = s * 1103515245 + 12345; v = 60 * bump(k, 50, 7) - 80 * bump(k, 85, 2) + 800 * bump(k, 90, 2.5) - 150 * bump(k, 95, 2) + 160 * bump(k, 140, 14) + 100 * $sin((b * 200 + k) / 160.0) + $signed(s[20:16]);
        @(negedge clk); x = v; iv = 1; @(negedge clk); iv = 0; repeat (2) @(negedge clk); if (k == 110) prev = len;
      end
    end
    if (n == 12 && !bad) $display("PASS: 12 of 12 beats, no false one, the last distance is %0d samples", rr); else $display("FAIL: %0d of 12 beats", n); $finish;
  end
endmodule
