// Heart beat detector for an ECG at about 250 to 500 samples per second: slope, square, sum over 16 samples, and a threshold that follows the signal.
// beat: one pulse per R wave; rr: samples between the last two beats (heart rate = 60 x sample rate / rr).
module qrs_detect (
  input  wire clk, input wire rst_n, input wire in_valid, input wire signed [11:0] ecg, input wire [7:0] quiet,   // quiet: no new beat for this many samples (0.2 s)
  output reg  beat, output reg [11:0] rr
);
  reg signed [11:0] d [0:3]; reg [15:0] q [0:15]; reg [19:0] sum, peak, noise; reg [3:0] p; reg [11:0] t; reg above;
  wire signed [12:0] slope = ecg - d[3]; wire [12:0] mag = slope[12] ? -slope : slope; wire [25:0] sq = mag * mag;
  wire [15:0] e = (|sq[25:22]) ? 16'hffff : sq[21:6];
  wire [19:0] thr = noise + ((peak - noise) >> 2) + 20'd64;
  wire late = (t > {4'd0, quiet});
  integer i;
  always @(posedge clk or negedge rst_n)
    if (!rst_n) begin sum <= 0; peak <= 0; noise <= 0; p <= 0; t <= 0; above <= 1'b0; beat <= 1'b0; rr <= 0; for (i = 0; i < 4; i = i + 1) d[i] <= 0; for (i = 0; i < 16; i = i + 1) q[i] <= 0; end
    else begin
      beat <= 1'b0;
      if (in_valid) begin
        d[0] <= ecg; for (i = 1; i < 4; i = i + 1) d[i] <= d[i-1];
        sum <= sum + {4'd0, e} - {4'd0, q[p]}; q[p] <= e; p <= p + 4'd1;
        if (t != 12'hfff) t <= t + 12'd1;
        above <= (sum > thr);
        if (sum > thr && !above && late) begin beat <= 1'b1; rr <= t; t <= 0; end
        // the peak falls slowly (about 1/512 per sample) and rises at once; the noise level follows the quiet parts
        peak <= (sum > peak) ? sum : peak - (peak >> 9);
        if (sum < thr) noise <= (sum > noise) ? noise + ((sum - noise) >> 5) : noise - ((noise - sum) >> 5);
      end
    end
endmodule
