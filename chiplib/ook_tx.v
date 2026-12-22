// On-off keying transmitter for a body-channel or radio link: sends packets of 1 to 16 bytes.
// On the air: preamble 1010... (16 bits), sync word D3 91, length, data, CRC-8. Manchester coded, so the carrier is on half of the time.
// `key` switches the carrier: connect it to `en` of the analog blocks ook_tx140 or tx_driver. A bit lasts 2 x (div + 1) clocks.
module ook_tx (
  input  wire       clk, input wire rst_n, input wire [7:0] div,
  input  wire       wr, input wire [7:0] wdata,               // fill the packet first
  input  wire       send, output wire busy, output reg key
);
  reg [7:0] buff [0:15]; reg [4:0] len, i; reg [2:0] st; reg [7:0] sh, crc; reg [2:0] b; reg half; reg [7:0] cnt;
  localparam IDLE = 3'd0, PRE = 3'd1, SYNC = 3'd2, LEN = 3'd3, DATA = 3'd4, CHK = 3'd5, TAIL = 3'd6;
  assign busy = (st != IDLE);
  function [7:0] crc8(input [7:0] c, input [7:0] d); integer k; begin crc8 = c ^ d; for (k = 0; k < 8; k = k + 1) crc8 = crc8[7] ? {crc8[6:0], 1'b0} ^ 8'h07 : {crc8[6:0], 1'b0}; end endfunction
  integer j;
  always @(posedge clk or negedge rst_n)
    if (!rst_n) begin len <= 0; i <= 0; st <= IDLE; sh <= 0; crc <= 0; b <= 0; half <= 1'b0; cnt <= 0; key <= 1'b0; for (j = 0; j < 16; j = j + 1) buff[j] <= 0; end
    else if (!busy) begin
      key <= 1'b0; cnt <= 0; half <= 1'b0; b <= 0; i <= 0; crc <= 0;
      if (wr && len < 5'd16) begin buff[len[3:0]] <= wdata; len <= len + 5'd1; end
      if (send && len != 0) begin st <= PRE; sh <= 8'haa; end
    end
    else begin
      key <= (st != TAIL) && (sh[7] ^ half);                   // 1 = on then off, 0 = off then on
      if (cnt != div) cnt <= cnt + 8'd1;
      else begin
        cnt <= 0; half <= ~half;
        if (half) begin
          b <= b + 3'd1; sh <= {sh[6:0], 1'b0};
          if (b == 3'd7) case (st)
            PRE:  begin i <= i + 5'd1; sh <= 8'haa; if (i == 5'd1) begin st <= SYNC; sh <= 8'hd3; i <= 0; end end
            SYNC: begin i <= i + 5'd1; sh <= 8'h91; if (i == 5'd1) begin st <= LEN; sh <= {3'd0, len}; crc <= crc8(8'd0, {3'd0, len}); i <= 0; end end
            LEN, DATA: begin i <= i + 5'd1; if (i == len) begin st <= CHK; sh <= crc; end else begin st <= DATA; sh <= buff[i[3:0]]; crc <= crc8(crc, buff[i[3:0]]); end end
            CHK:  begin st <= TAIL; end
            default: begin st <= IDLE; len <= 0; end           // a short silence ends the packet
          endcase
        end
      end
    end
endmodule
