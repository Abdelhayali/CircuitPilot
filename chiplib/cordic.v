// CORDIC: sine and cosine of an angle without multipliers, 16 clocks. angle: 65536 = 360 degrees; results: 16384 = 1.0.
module cordic (
  input  wire clk, input wire rst_n, input wire start, input wire [15:0] angle,
  output reg  done, output reg signed [15:0] cosine, output reg signed [15:0] sine
);
  reg signed [18:0] x, y; reg signed [17:0] z; reg [3:0] i; reg run, flip;
  reg [15:0] a;                                                  // atan(2^-i), 65536 x 4 = 360 degrees
  always @* case (i) 4'd0: a = 16'd32768; 4'd1: a = 16'd19344; 4'd2: a = 16'd10221; 4'd3: a = 16'd5188; 4'd4: a = 16'd2604; 4'd5: a = 16'd1303; 4'd6: a = 16'd652; 4'd7: a = 16'd326; 4'd8: a = 16'd163; 4'd9: a = 16'd81; 4'd10: a = 16'd41; 4'd11: a = 16'd20; 4'd12: a = 16'd10; 4'd13: a = 16'd5; 4'd14: a = 16'd3; 4'd15: a = 16'd1; endcase
  wire signed [18:0] xs = x >>> i, ys = y >>> i; wire neg = z[17];
  wire signed [18:0] xr = (x + 19'sd2) >>> 2, yr = (y + 19'sd2) >>> 2;
  always @(posedge clk or negedge rst_n)
    if (!rst_n) begin x <= 0; y <= 0; z <= 0; i <= 0; run <= 1'b0; flip <= 1'b0; done <= 1'b0; cosine <= 0; sine <= 0; end
    else begin
      done <= 1'b0;
      if (start) begin
        run <= 1'b1; i <= 0; x <= 19'sd39797; y <= 0;             // 0.60725 x 65536: takes out the gain of the rotations
        flip <= angle[15] ^ angle[14];                           // the left half of the circle: turn by 180 degrees
        z <= $signed({angle[14], angle[14:0], 2'b00});
      end
      else if (run) begin
        if (neg) begin x <= x + ys; y <= y - xs; z <= z + $signed({2'd0, a}); end else begin x <= x - ys; y <= y + xs; z <= z - $signed({2'd0, a}); end
        i <= i + 4'd1; if (i == 4'd15) run <= 1'b0;
      end
      else if (i == 4'd0 && !done && (x != 0 || y != 0)) begin done <= 1'b1; cosine <= flip ? -xr[15:0] : xr[15:0]; sine <= flip ? -yr[15:0] : yr[15:0]; x <= 0; y <= 0; end
    end
endmodule
