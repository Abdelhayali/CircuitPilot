`timescale 1ns/1ps
module uart_tb;
  reg clk = 0, rst_n = 0, start = 0; reg [7:0] d = 0; wire busy, line, valid, err; wire [7:0] q; integer i, bad = 0, got = 0; reg [7:0] want;
  uart dut (.clk(clk), .rst_n(rst_n), .div(16'd16), .tx_data(d), .tx_start(start), .tx_busy(busy), .txd(line), .rxd(line), .rx_data(q), .rx_valid(valid), .rx_error(err));
  always #10 clk = ~clk;
  always @(posedge clk) begin if (valid) begin got = got + 1; if (q !== want) begin bad = bad + 1; $display("FAIL: sent %h, received %h", want, q); end end if (err) bad = bad + 1; end
  initial begin
    $dumpfile("waves.vcd"); $dumpvars(0, uart_tb);
    #55 rst_n = 1;
    for (i = 0; i < 20; i = i + 1) begin @(negedge clk); d = i * 37 + 5; want = d; start = 1; @(negedge clk); start = 0; wait (!busy); repeat (4) @(negedge clk); end
    repeat (40) @(negedge clk);
    if (!bad && got == 20) $display("PASS: 20 bytes sent and received"); else $display("FAIL: %0d received, %0d wrong", got, bad);
    $finish;
  end
endmodule
