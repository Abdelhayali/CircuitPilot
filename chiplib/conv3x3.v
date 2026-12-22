// Image filter with a 3 x 3 kernel, one pixel per clock, for lines of 32 pixels: edges, blur, or the first layer of a vision network.
// k: nine signed 8-bit weights, k[7:0] belongs to the oldest pixel (top left). The result is clipped to 0..255 after >> shift.
module conv3x3 (
  input  wire clk, input wire rst_n, input wire [71:0] k, input wire [3:0] shift,
  input  wire pix_valid, input wire pix_first, input wire [7:0] pix,                 // pix_first: the first pixel of an image
  output reg  out_valid, output reg [7:0] out
);
  reg [7:0] l1 [0:31], l2 [0:31]; reg [4:0] x; reg [1:0] rows; reg [7:0] w [0:8]; reg ready;
  wire [4:0] xi = pix_first ? 5'd0 : x; wire [1:0] ri = pix_first ? 2'd0 : rows;
  integer i;
  always @(posedge clk) if (pix_valid) begin l2[xi] <= l1[xi]; l1[xi] <= pix; end
  wire signed [20:0] p [0:9]; assign p[0] = 21'sd0;
  genvar g; generate for (g = 0; g < 9; g = g + 1) begin : mul assign p[g+1] = p[g] + $signed({1'b0, w[g]}) * $signed(k[g*8 +: 8]); end endgenerate
  wire signed [20:0] t = p[9] >>> shift;
  always @(posedge clk or negedge rst_n)
    if (!rst_n) begin x <= 0; rows <= 0; ready <= 1'b0; out_valid <= 1'b0; out <= 0; for (i = 0; i < 9; i = i + 1) w[i] <= 0; end
    else begin
      ready <= pix_valid && (ri == 2'd2) && (xi >= 5'd2);
      out_valid <= ready; out <= (t < 0) ? 8'd0 : (t > 255) ? 8'd255 : t[7:0];
      if (pix_valid) begin
        x <= xi + 5'd1; rows <= (xi == 5'd31 && ri != 2'd2) ? ri + 2'd1 : ri;
        w[0] <= w[1]; w[1] <= w[2]; w[2] <= l2[xi]; w[3] <= w[4]; w[4] <= w[5]; w[5] <= l1[xi]; w[6] <= w[7]; w[7] <= w[8]; w[8] <= pix;
      end
    end
endmodule
