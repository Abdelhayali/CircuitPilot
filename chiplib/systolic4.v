// Systolic array: multiplies two 4 x 4 matrices of signed 8-bit numbers with 16 multipliers, 64 products in 10 clocks.
// After `start`, give one column of A (a0..a3, a0 in bits 7..0) and one row of B per clock for 4 clocks, beginning in the clock of start.
module systolic4 (
  input  wire clk, input wire rst_n, input wire start,
  input  wire [31:0] a_col, input wire [31:0] b_row,
  output reg  done, input wire [3:0] sel, output wire signed [19:0] result          // sel = {row, column}
);
  reg [3:0] t; reg run; wire feed = start | (run && t < 4'd4);
  reg signed [7:0] ad [0:3][0:2], bd [0:3][0:2];                                    // delays that give the data its slant
  reg signed [7:0] ar [0:3][0:3], br [0:3][0:3]; reg signed [19:0] c [0:3][0:3];
  wire signed [7:0] ai [0:3], bi [0:3];
  genvar g;
  generate for (g = 0; g < 4; g = g + 1) begin : inp
    if (g == 0) begin : first assign ai[g] = feed ? a_col[7:0] : 8'd0, bi[g] = feed ? b_row[7:0] : 8'd0; end
    else begin : rest assign ai[g] = ad[g][g-1], bi[g] = bd[g][g-1]; end
  end endgenerate
  assign result = c[sel[3:2]][sel[1:0]];
  integer i, j;
  reg signed [7:0] x, y;
  always @(posedge clk or negedge rst_n)
    if (!rst_n) begin
      t <= 0; run <= 1'b0; done <= 1'b0;
      for (i = 0; i < 4; i = i + 1) begin for (j = 0; j < 4; j = j + 1) begin ar[i][j] <= 0; br[i][j] <= 0; c[i][j] <= 0; end for (j = 0; j < 3; j = j + 1) begin ad[i][j] <= 0; bd[i][j] <= 0; end end
    end
    else begin
      done <= run && (t == 4'd10);
      if (start) begin run <= 1'b1; t <= 4'd1; end else if (run) begin t <= t + 4'd1; if (t == 4'd10) run <= 1'b0; end
      for (i = 0; i < 4; i = i + 1) begin
        ad[i][0] <= feed ? a_col[i*8 +: 8] : 8'd0; bd[i][0] <= feed ? b_row[i*8 +: 8] : 8'd0;
        for (j = 1; j < 3; j = j + 1) begin ad[i][j] <= ad[i][j-1]; bd[i][j] <= bd[i][j-1]; end
        for (j = 0; j < 4; j = j + 1) begin
          x = (j == 0) ? ai[i] : ar[i][(j + 3) % 4]; y = (i == 0) ? bi[j] : br[(i + 3) % 4][j];
          ar[i][j] <= x; br[i][j] <= y;
          if (start) c[i][j] <= (i == 0 && j == 0) ? x * y : 20'sd0; else if (run) c[i][j] <= c[i][j] + x * y;
        end
      end
    end
endmodule
