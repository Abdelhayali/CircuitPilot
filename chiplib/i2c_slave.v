// I2C slave with 16 registers of 8 bits. Write: address, register number, data ... Read: from the register number written last.
// clk must be at least 20 times the bus speed. sda_oe = 1 pulls the wire low (open drain).
module i2c_slave (
  input  wire clk, input wire rst_n, input wire [6:0] addr,
  input  wire scl, input wire sda, output reg sda_oe,
  output wire [127:0] regs                                    // register 0 in bits 7..0
);
  reg [2:0] c, d; reg [3:0] n; reg [7:0] sh; reg [1:0] st; reg [3:0] p; reg rd; reg [7:0] r [0:15];
  localparam IDLE = 2'd0, ADDR = 2'd1, PTR = 2'd2, DATA = 2'd3;
  wire rise = (c[2:1] == 2'b01), fall = (c[2:1] == 2'b10);
  wire start = c[2] & c[1] & (d[2:1] == 2'b10), stop = c[2] & c[1] & (d[2:1] == 2'b01);
  genvar g; generate for (g = 0; g < 16; g = g + 1) begin : o assign regs[g*8 +: 8] = r[g]; end endgenerate
  integer i;
  always @(posedge clk or negedge rst_n)
    if (!rst_n) begin c <= 3'b111; d <= 3'b111; n <= 0; sh <= 0; st <= IDLE; p <= 0; rd <= 1'b0; sda_oe <= 1'b0; for (i = 0; i < 16; i = i + 1) r[i] <= 0; end
    else begin
      c <= {c[1:0], scl}; d <= {d[1:0], sda};
      if (start) begin st <= ADDR; n <= 0; rd <= 1'b0; sda_oe <= 1'b0; end
      else if (stop) begin st <= IDLE; sda_oe <= 1'b0; end
      else if (st != IDLE) begin
        if (rise) begin
          n <= n + 4'd1;
          if (n < 4'd8) sh <= {sh[6:0], d[1]};
          else if (rd && d[1]) st <= IDLE;                     // the master wants no more
        end
        if (fall) begin
          sda_oe <= 1'b0;
          if (n == 4'd8) begin                                 // the ACK bit begins
            if (st == ADDR) begin if (sh[7:1] == addr) sda_oe <= 1'b1; else st <= IDLE; end
            else if (!rd) begin
              sda_oe <= 1'b1;
              if (st == PTR) p <= sh[3:0]; else begin r[p] <= sh; p <= p + 4'd1; end
            end
          end
          else if (n == 4'd9) begin                            // the next byte begins
            n <= 0;
            if (st == ADDR) begin st <= sh[0] ? DATA : PTR; rd <= sh[0]; end
            else if (st == PTR) st <= DATA;
            if (rd || (st == ADDR && sh[0])) begin sh <= r[p]; p <= p + 4'd1; sda_oe <= ~r[p][7]; end
          end
          else if (rd) sda_oe <= ~sh[7];                       // sh moves up at every rising edge
        end
      end
    end
endmodule
