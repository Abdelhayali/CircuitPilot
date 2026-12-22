// First-in first-out buffer between two clocks, 16 bytes. The pointers cross in Gray code, so one wrong moment never gives a wrong count.
module fifo_async (
  input  wire wclk, input wire wrst_n, input wire wr, input wire [7:0] wdata, output reg full,
  input  wire rclk, input wire rrst_n, input wire rd, output wire [7:0] rdata, output reg empty
);
  reg [7:0] m [0:15]; reg [4:0] wb, wg, rb, rg, wr1, wr2, rw1, rw2;
  wire [4:0] wbn = wb + {4'd0, wr & ~full}, wgn = (wbn >> 1) ^ wbn, rbn = rb + {4'd0, rd & ~empty}, rgn = (rbn >> 1) ^ rbn;
  assign rdata = m[rb[3:0]];
  always @(posedge wclk) if (wr && !full) m[wb[3:0]] <= wdata;
  always @(posedge wclk or negedge wrst_n)
    if (!wrst_n) begin wb <= 0; wg <= 0; wr1 <= 0; wr2 <= 0; full <= 1'b0; end
    else begin wb <= wbn; wg <= wgn; wr1 <= rg; wr2 <= wr1; full <= (wgn == {~wr2[4:3], wr2[2:0]}); end
  always @(posedge rclk or negedge rrst_n)
    if (!rrst_n) begin rb <= 0; rg <= 0; rw1 <= 0; rw2 <= 0; empty <= 1'b1; end
    else begin rb <= rbn; rg <= rgn; rw1 <= wg; rw2 <= rw1; empty <= (rgn == rw2); end
endmodule
