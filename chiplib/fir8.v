// FIR filter with 8 programmable coefficients (signed 12 bits) for 12-bit samples. One multiplier is shared: 9 clocks per sample.
module fir8 (
  input  wire clk, input wire rst_n,
  input  wire cw, input wire [2:0] caddr, input wire signed [11:0] cdata,            // coefficients; 2048 stands for 1.0
  input  wire in_valid, input wire signed [11:0] x, output reg out_valid, output reg signed [11:0] y, output wire busy
);
  reg signed [11:0] c [0:7], d [0:7]; reg signed [26:0] acc; reg [3:0] n;
  assign busy = (n != 0);
  wire [2:0] i = n[2:0] - 3'd1;
  wire signed [23:0] p = c[i] * d[i]; wire signed [26:0] s = (acc + p + 27'sd1024) >>> 11;
  integer k;
  always @(posedge clk or negedge rst_n)
    if (!rst_n) begin acc <= 0; n <= 0; out_valid <= 1'b0; y <= 0; for (k = 0; k < 8; k = k + 1) begin c[k] <= 0; d[k] <= 0; end end
    else begin
      out_valid <= 1'b0; if (cw) c[caddr] <= cdata;
      if (!busy) begin if (in_valid) begin d[0] <= x; for (k = 1; k < 8; k = k + 1) d[k] <= d[k-1]; acc <= 0; n <= 4'd8; end end
      else begin acc <= acc + p; n <= n - 4'd1; if (n == 4'd1) begin out_valid <= 1'b1; y <= (s > 2047) ? 12'sd2047 : (s < -2048) ? -12'sd2048 : s[11:0]; end end
    end
endmodule
