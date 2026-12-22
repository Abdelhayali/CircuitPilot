// Second-order IIR filter (biquad): low-pass, high-pass, notch or band-pass, set by its five coefficients. 16-bit samples, 6 clocks each.
// Coefficients are signed 18 bits with 65536 = 1.0. y = b0 x + b1 x1 + b2 x2 - a1 y1 - a2 y2.
module biquad (
  input  wire clk, input wire rst_n,
  input  wire signed [17:0] b0, input wire signed [17:0] b1, input wire signed [17:0] b2, input wire signed [17:0] a1, input wire signed [17:0] a2,
  input  wire in_valid, input wire signed [15:0] x, output reg out_valid, output reg signed [15:0] y
);
  reg signed [21:0] x0, x1, x2, y1, y2; reg signed [43:0] acc; reg [2:0] n;           // 6 more bits behind the point keep the rounding noise low
  reg signed [17:0] c; reg signed [21:0] v;
  always @* case (n) 3'd1: begin c = b0; v = x0; end 3'd2: begin c = b1; v = x1; end 3'd3: begin c = b2; v = x2; end 3'd4: begin c = -a1; v = y1; end default: begin c = -a2; v = y2; end endcase
  wire signed [43:0] s = acc >>> 16; wire signed [21:0] yn = (s > 44'sd2097151) ? 22'sd2097151 : (s < -44'sd2097152) ? -22'sd2097152 : s[21:0];
  always @(posedge clk or negedge rst_n)
    if (!rst_n) begin x0 <= 0; x1 <= 0; x2 <= 0; y1 <= 0; y2 <= 0; acc <= 0; n <= 0; out_valid <= 1'b0; y <= 0; end
    else begin
      out_valid <= 1'b0;
      if (n == 0) begin if (in_valid) begin x0 <= {x, 6'd0}; acc <= 44'sd32768; n <= 3'd1; end end
      else if (n <= 3'd5) begin acc <= acc + c * v; n <= n + 3'd1; end
      else begin y1 <= yn; y2 <= y1; x1 <= x0; x2 <= x1; y <= yn[21:6]; out_valid <= 1'b1; n <= 0; end
    end
endmodule
