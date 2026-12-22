// A network with 16 inputs, 8 hidden neurons (ReLU) and 4 outputs, random weights, checked against the same sums in the testbench.
`timescale 1ns/1ps
module nn_accel_tb;
  reg clk = 0, rst_n = 0, we = 0, st = 0, relu = 0; reg [6:0] wa = 0; reg [31:0] wd = 0, s = 11; reg [3:0] ib = 0, ob = 0, ra = 0; reg [5:0] wb = 0; reg [2:0] ni = 0; reg [4:0] no = 0, sh = 0; wire busy, done; wire [31:0] rd; wire [4:0] best;
  reg signed [7:0] x [0:15], h [0:7], y [0:3], w1 [0:127], w2 [0:31]; integer b1 [0:7], b2 [0:3]; integer n, i, j, a, bad = 0, clocks, top;
  nn_accel dut (.clk(clk), .rst_n(rst_n), .we(we), .waddr(wa), .wdata(wd), .start(st), .in_base(ib), .out_base(ob), .w_base(wb), .n_in_words(ni), .n_out(no), .shift(sh), .relu(relu), .busy(busy), .done(done), .raddr(ra), .rdata(rd), .best(best));
  always #10 clk = ~clk;
  always @(posedge clk) if (busy) clocks = clocks + 1;
  function signed [7:0] rnd(input integer k); begin s = s * 1103515245 + 12345; rnd = s[23:16]; end endfunction
  function signed [7:0] fin(input integer v, input integer k, input r); integer t; begin t = v >>> k; if (r && t < 0) t = 0; if (t > 127) t = 127; if (t < -128) t = -128; fin = t; end endfunction
  task wr(input [6:0] ad, input [31:0] d); begin @(negedge clk); we = 1; wa = ad; wd = d; @(negedge clk); we = 0; end endtask
  task layer(input [3:0] i0, o0, input [5:0] w0, input [2:0] nw, input [4:0] k, z, input r); begin @(negedge clk); ib = i0; ob = o0; wb = w0; ni = nw; no = k; sh = z; relu = r; st = 1; @(negedge clk); st = 0; @(posedge done); @(negedge clk); end endtask
  initial begin
    $dumpfile("waves.vcd"); $dumpvars(0, nn_accel_tb); #55 rst_n = 1;
    for (j = 0; j < 8; j = j + 1) begin b1[j] = rnd(0) * 20; wr(64 + j * 5, b1[j]); for (i = 0; i < 16; i = i + 1) w1[j*16+i] = rnd(0); for (i = 0; i < 4; i = i + 1) wr(65 + j * 5 + i, {w1[j*16+i*4+3], w1[j*16+i*4+2], w1[j*16+i*4+1], w1[j*16+i*4]}); end
    for (j = 0; j < 4; j = j + 1) begin b2[j] = rnd(0) * 20; wr(64 + 40 + j * 3, b2[j]); for (i = 0; i < 8; i = i + 1) w2[j*8+i] = rnd(0); for (i = 0; i < 2; i = i + 1) wr(105 + j * 3 + i, {w2[j*8+i*4+3], w2[j*8+i*4+2], w2[j*8+i*4+1], w2[j*8+i*4]}); end
    for (n = 0; n < 12; n = n + 1) begin
      for (i = 0; i < 16; i = i + 1) x[i] = rnd(0);
      for (i = 0; i < 4; i = i + 1) wr(i, {x[i*4+3], x[i*4+2], x[i*4+1], x[i*4]});
      clocks = 0; layer(0, 4, 0, 4, 8, 8, 1); layer(4, 8, 40, 2, 4, 8, 0);
      for (j = 0; j < 8; j = j + 1) begin a = b1[j]; for (i = 0; i < 16; i = i + 1) a = a + w1[j*16+i] * x[i]; h[j] = fin(a, 8, 1); end
      top = 0;
      for (j = 0; j < 4; j = j + 1) begin a = b2[j]; for (i = 0; i < 8; i = i + 1) a = a + w2[j*8+i] * h[i]; y[j] = fin(a, 8, 0); if (y[j] > y[top]) top = j; end
      ra = 8; #1 if (rd !== {y[3], y[2], y[1], y[0]} || best !== top) begin bad = bad + 1; $display("FAIL: outputs %h, expected %h%h%h%h", rd, y[3], y[2], y[1], y[0]); end
    end
    if (!bad) $display("PASS: 12 runs of a 16-8-4 network, %0d clocks each", clocks); $finish;
  end
endmodule
