// Multiply-accumulate unit with four lanes: acc = acc + a0*b0 + a1*b1 + a2*b2 + a3*b3, signed 8-bit numbers, 24-bit sum. The heart of a neural network.
module mac4 (
  input  wire clk, input wire rst_n, input wire clear, input wire en,
  input  wire [31:0] a, input wire [31:0] b, output reg signed [23:0] acc
);
  wire signed [15:0] p0 = $signed(a[7:0]) * $signed(b[7:0]), p1 = $signed(a[15:8]) * $signed(b[15:8]), p2 = $signed(a[23:16]) * $signed(b[23:16]), p3 = $signed(a[31:24]) * $signed(b[31:24]);
  reg signed [17:0] s; reg go, clr;                            // pipeline: products and their sum, then the accumulator
  always @(posedge clk or negedge rst_n)
    if (!rst_n) begin s <= 0; go <= 1'b0; clr <= 1'b0; acc <= 0; end
    else begin s <= p0 + p1 + p2 + p3; go <= en; clr <= clear; if (clr) acc <= go ? {{6{s[17]}}, s} : 24'd0; else if (go) acc <= acc + {{6{s[17]}}, s}; end
endmodule
