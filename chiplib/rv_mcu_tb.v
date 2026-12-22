// The demo program prints "Hi" and then sends every received byte back plus one, while the timer interrupt counts on the GPIO pins.
`timescale 1ns/1ps
module rv_mcu_tb;
  reg clk = 0, rst_n = 0, start = 0; reg [7:0] d = 0; wire line, back, busy, val, halted; wire [7:0] q, go, oe; reg [7:0] got [0:15]; integer n = 0, bad = 0;
  rv_mcu dut (.clk(clk), .rst_n(rst_n), .gpio_i(8'h00), .gpio_o(go), .gpio_oe(oe), .txd(line), .rxd(back), .halted(halted));
  uart pc (.clk(clk), .rst_n(rst_n), .div(16'd32), .tx_data(d), .tx_start(start), .tx_busy(busy), .txd(back), .rxd(line), .rx_data(q), .rx_valid(val), .rx_error());
  always #10 clk = ~clk;
  always @(posedge clk) if (val) begin got[n] = q; n = n + 1; end
  task send(input [7:0] c); begin @(negedge clk) d = c; start = 1; @(negedge clk) start = 0; wait (!busy); end endtask
  initial begin
    $dumpfile("waves.vcd"); $dumpvars(0, rv_mcu_tb);
    #55 rst_n = 1; wait (n == 2); if (got[0] !== "H" || got[1] !== "i") begin bad = bad + 1; $display("FAIL: the greeting is %c%c", got[0], got[1]); end
    send("A"); wait (n == 3); send("x"); wait (n == 4);
    if (got[2] !== "B" || got[3] !== "y") begin bad = bad + 1; $display("FAIL: sent A x, received %c %c", got[2], got[3]); end
    if (oe !== 8'hff || go < 2) begin bad = bad + 1; $display("FAIL: the timer interrupt does not count (%0d)", go); end
    if (halted) begin bad = bad + 1; $display("FAIL: the processor stopped"); end
    if (!bad) $display("PASS: greeting, UART both ways, %0d timer interrupts", go);
    $finish;
  end
  initial begin #2000000 $display("FAIL: no answer, %0d bytes received", n); $finish; end
endmodule
