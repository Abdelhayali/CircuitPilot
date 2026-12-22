// UART: transmitter and receiver, 8 data bits, no parity, 1 stop bit.
// div = clock frequency / baud rate, for example 50 MHz / 115200 = 434. At least 8.
module uart (
  input  wire        clk, input wire rst_n,
  input  wire [15:0] div,
  input  wire [7:0]  tx_data, input wire tx_start,   // start while tx_busy is low
  output wire        tx_busy, output reg txd,
  input  wire        rxd,
  output reg  [7:0]  rx_data, output reg rx_valid, output reg rx_error   // rx_error: the stop bit was missing
);
  // transmitter: start bit, 8 bits (lowest first), stop bit
  reg [15:0] tcnt; reg [3:0] tbit; reg [8:0] tsh;
  assign tx_busy = (tbit != 0);
  always @(posedge clk or negedge rst_n)
    if (!rst_n) begin tcnt <= 0; tbit <= 0; tsh <= 0; txd <= 1'b1; end
    else if (!tx_busy) begin
      txd <= 1'b1;
      if (tx_start) begin tsh <= {1'b1, tx_data}; txd <= 1'b0; tbit <= 4'd10; tcnt <= div - 16'd1; end
    end
    else if (tcnt != 0) tcnt <= tcnt - 16'd1;
    else begin tcnt <= div - 16'd1; tbit <= tbit - 4'd1; txd <= tsh[0]; tsh <= {1'b1, tsh[8:1]}; end

  // receiver: two flip-flops against metastability, then each bit is read in its middle
  reg r1, r2; reg [15:0] rcnt; reg [3:0] rbit; reg [7:0] rsh; reg busy;
  always @(posedge clk or negedge rst_n)
    if (!rst_n) begin r1 <= 1'b1; r2 <= 1'b1; rcnt <= 0; rbit <= 0; rsh <= 0; busy <= 1'b0; rx_data <= 0; rx_valid <= 1'b0; rx_error <= 1'b0; end
    else begin
      r1 <= rxd; r2 <= r1; rx_valid <= 1'b0; rx_error <= 1'b0;
      if (!busy) begin if (!r2) begin busy <= 1'b1; rbit <= 0; rcnt <= {1'b0, div[15:1]}; end end
      else if (rcnt != 0) rcnt <= rcnt - 16'd1;
      else begin
        rcnt <= div - 16'd1; rbit <= rbit + 4'd1;
        if (rbit == 0) begin if (r2) busy <= 1'b0; end          // only a glitch, not a start bit
        else if (rbit <= 4'd8) rsh <= {r2, rsh[7:1]};
        else begin busy <= 1'b0; rx_data <= rsh; rx_valid <= r2; rx_error <= !r2; end
      end
    end
endmodule
