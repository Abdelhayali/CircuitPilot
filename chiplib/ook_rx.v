// On-off keying receiver for the packets of ook_tx. `din` comes from the comparator behind the envelope detector (analog block ook_rx140).
// It samples each half bit in its middle, follows the edges to stay in step, looks for the sync word and checks the CRC. div as in the transmitter.
module ook_rx (
  input  wire       clk, input wire rst_n, input wire [7:0] div, input wire din,
  output reg  [7:0] data, output reg valid,                    // one pulse per byte
  output reg        done, output reg ok, output reg [4:0] length
);
  reg [2:0] s; reg f; reg [7:0] cnt; reg last, halves; reg [15:0] w; reg [2:0] b; reg [1:0] st; reg [4:0] left; reg [7:0] crc; reg [3:0] err;
  localparam HUNT = 2'd0, LEN = 2'd1, DATA = 2'd2, CHK = 2'd3;
  function [7:0] crc8(input [7:0] c, input [7:0] d); integer k; begin crc8 = c ^ d; for (k = 0; k < 8; k = k + 1) crc8 = crc8[7] ? {crc8[6:0], 1'b0} ^ 8'h07 : {crc8[6:0], 1'b0}; end endfunction
  wire maj = (s[2] & s[1]) | (s[1] & s[0]) | (s[2] & s[0]);    // two of three: a single wrong sample does not matter
  wire sample = (cnt == {1'b0, div[7:1]});
  wire bitv = last, good = (last != f);                        // a proper Manchester bit has two different halves
  wire [15:0] wn = {w[14:0], bitv}; wire [7:0] by = wn[7:0];
  always @(posedge clk or negedge rst_n)
    if (!rst_n) begin s <= 0; f <= 1'b0; cnt <= 0; last <= 1'b0; halves <= 1'b0; w <= 0; b <= 0; st <= HUNT; left <= 0; crc <= 0; err <= 0; data <= 0; valid <= 1'b0; done <= 1'b0; ok <= 1'b0; length <= 0; end
    else begin
      s <= {s[1:0], din}; f <= maj; valid <= 1'b0; done <= 1'b0;
      if (f != maj) cnt <= 0;                                  // an edge: a half bit begins here
      else cnt <= (cnt == div) ? 8'd0 : cnt + 8'd1;
      if (sample && f == maj) begin
        last <= f; halves <= ~halves;
        if (st == HUNT && !good) halves <= 1'b1;               // two equal halves in a row: the bit border is between them
        if (halves) begin
          w <= wn; b <= b + 3'd1;
          case (st)
            HUNT: if (wn == 16'hd391 && good) begin st <= LEN; b <= 0; crc <= 0; err <= 0; end
            default: begin
              if (!good) err <= (err == 4'd15) ? 4'd15 : err + 4'd1;
              if (b == 3'd7) case (st)
                LEN:  begin length <= by[4:0]; left <= by[4:0]; crc <= crc8(8'd0, by); st <= (by == 0 || by > 8'd16) ? HUNT : DATA; end
                DATA: begin data <= by; valid <= 1'b1; crc <= crc8(crc, by); left <= left - 5'd1; if (left == 5'd1) st <= CHK; end
                default: begin done <= 1'b1; ok <= (by == crc) && (err == 0) && good; st <= HUNT; end
              endcase
            end
          endcase
        end
      end
    end
endmodule
