// APB slave with 8 registers of 32 bits: the standard way to attach your own block to an Arm or RISC-V system. Registers 0-3 are outputs of the software, 4-7 inputs.
module apb_regs (
  input  wire pclk, input wire presetn, input wire psel, input wire penable, input wire pwrite, input wire [7:0] paddr, input wire [31:0] pwdata,
  output reg  [31:0] prdata, output wire pready, output wire pslverr,
  output wire [127:0] ctrl, input wire [127:0] status
);
  reg [31:0] r [0:3]; integer i;
  assign pready = 1'b1, pslverr = psel & penable & (|paddr[7:5] | (pwrite & paddr[4])), ctrl = {r[3], r[2], r[1], r[0]};
  always @(posedge pclk or negedge presetn)
    if (!presetn) begin prdata <= 0; for (i = 0; i < 4; i = i + 1) r[i] <= 0; end
    else if (psel && !penable) prdata <= (|paddr[7:5]) ? 32'd0 : paddr[4] ? status[{paddr[3:2], 5'd0} +: 32] : r[paddr[3:2]];
    else if (psel && penable && pwrite && !pslverr) r[paddr[3:2]] <= pwdata;
endmodule
