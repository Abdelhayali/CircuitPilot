`timescale 1ns/1ps
module spi_master_tb;
  reg clk = 0, rst_n = 0, start = 0, cpol = 0, cpha = 0; reg [7:0] d = 0; wire [7:0] q; wire done, busy, sclk, mosi, cs_n; integer m, i, bad = 0;
  reg [7:0] ssh, sgot, answer; reg sout = 0;
  spi_master dut (.clk(clk), .rst_n(rst_n), .div(8'd3), .cpol(cpol), .cpha(cpha), .tx_data(d), .start(start), .hold(1'b0), .rx_data(q), .done(done), .busy(busy), .sclk(sclk), .mosi(mosi), .miso(sout), .cs_n(cs_n));
  always #10 clk = ~clk;
  // a simple slave for all modes
  always @(negedge cs_n) begin ssh = answer; sout = cpha ? 1'b0 : answer[7]; end
  always @(sclk) if (!cs_n) begin
    if ((sclk != cpol) ^ cpha) sgot = {sgot[6:0], mosi};
    else if (cpha) begin sout = ssh[7]; ssh = ssh << 1; end
    else begin ssh = ssh << 1; sout = ssh[7]; end
  end
  initial begin
    $dumpfile("waves.vcd"); $dumpvars(0, spi_master_tb);
    #55 rst_n = 1;
    for (m = 0; m < 4; m = m + 1) begin
      {cpol, cpha} = m; repeat (4) @(negedge clk);
      for (i = 0; i < 8; i = i + 1) begin
        d = 8'h3c + i * 29; answer = ~d + i; @(negedge clk); start = 1; @(negedge clk); start = 0; @(posedge done); @(negedge clk);
        if (q !== answer) begin bad = bad + 1; $display("FAIL: mode %0d read %h, expected %h", m, q, answer); end
        if (sgot !== d) begin bad = bad + 1; $display("FAIL: mode %0d slave got %h, expected %h", m, sgot, d); end
        repeat (6) @(negedge clk);
      end
    end
    if (!bad) $display("PASS: 32 bytes both ways in all four modes");
    $finish;
  end
endmodule
