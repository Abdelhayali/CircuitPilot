// Manchester encoder and decoder for a one-wire link: 0 = low then high, 1 = high then low.
// A frame: 8 zeros (preamble), one 1, then 8 data bits, highest first. A bit lasts 16 clocks. The receiver finds the timing itself.
module manchester (
  input  wire clk, input wire rst_n,
  input  wire [7:0] tx_data, input wire tx_start, output wire tx_busy, output reg txd,
  input  wire rxd, output reg [7:0] rx_data, output reg rx_valid
);
  reg [16:0] sh; reg [4:0] nb; reg [3:0] ph;
  assign tx_busy = (nb != 0);
  always @(posedge clk or negedge rst_n)
    if (!rst_n) begin sh <= 0; nb <= 0; ph <= 0; txd <= 1'b0; end
    else if (!tx_busy) begin txd <= 1'b0; ph <= 0; if (tx_start) begin sh <= {8'h00, 1'b1, tx_data}; nb <= 5'd17; end end
    else begin txd <= sh[16] ^ ph[3]; ph <= ph + 4'd1; if (&ph) begin sh <= {sh[15:0], 1'b0}; nb <= nb - 5'd1; end end

  // receiver: the edge in the middle of a bit gives the value; an edge less than 12 clocks after the last one lies between two bits
  reg [2:0] r; reg [4:0] t; reg sync; reg [3:0] n; reg [2:0] pre; reg [6:0] q;
  wire edg = (r[2] != r[1]), mid = edg && (t >= 5'd11), v = r[2];
  always @(posedge clk or negedge rst_n)
    if (!rst_n) begin r <= 0; t <= 5'd31; sync <= 1'b0; n <= 0; pre <= 0; q <= 0; rx_data <= 0; rx_valid <= 1'b0; end
    else begin
      r <= {r[1:0], rxd}; rx_valid <= 1'b0;
      if (mid) begin
        t <= 0;
        if (!sync) begin if (v) begin sync <= (pre >= 3'd4); pre <= 0; n <= 0; end else if (pre != 3'd7) pre <= pre + 3'd1; end
        else begin q <= {q[5:0], v}; n <= n + 4'd1; if (n == 4'd7) begin rx_data <= {q, v}; rx_valid <= 1'b1; sync <= 1'b0; end end
      end
      else if (t != 5'd31) t <= t + 5'd1;
      else begin sync <= 1'b0; pre <= 0; end                   // silence: the next edge starts a new frame
    end
endmodule
