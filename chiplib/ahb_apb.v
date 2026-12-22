// Bridge from AHB-Lite (the bus of an Arm Cortex-M or a fast RISC-V core) to four APB slaves of 4 kilobytes each.
module ahb_apb (
  input  wire hclk, input wire hresetn, input wire hsel, input wire [31:0] haddr, input wire [1:0] htrans, input wire hwrite, input wire hready_in, input wire [31:0] hwdata,
  output reg  [31:0] hrdata, output reg hready, output reg hresp,
  output reg  [3:0] psel, output reg penable, output reg pwrite, output reg [11:0] paddr, output reg [31:0] pwdata, input wire [127:0] prdata, input wire [3:0] pready, input wire [3:0] pslverr
);
  reg [1:0] st, s; localparam IDLE = 2'd0, SETUP = 2'd1, ACCESS = 2'd2, ERR = 2'd3;
  always @(posedge hclk or negedge hresetn)
    if (!hresetn) begin st <= IDLE; s <= 0; hrdata <= 0; hready <= 1'b1; hresp <= 1'b0; psel <= 0; penable <= 1'b0; pwrite <= 1'b0; paddr <= 0; pwdata <= 0; end
    else case (st)
      IDLE: begin hresp <= 1'b0; if (hsel && htrans[1] && hready_in) begin st <= SETUP; hready <= 1'b0; s <= haddr[13:12]; paddr <= haddr[11:0]; pwrite <= hwrite; end end
      SETUP: begin pwdata <= hwdata; if (psel == 0) psel <= 4'd1 << s; else begin penable <= 1'b1; st <= ACCESS; end end
      ACCESS: if (pready[s]) begin psel <= 0; penable <= 1'b0; hrdata <= prdata[{s, 5'd0} +: 32]; hresp <= pslverr[s]; hready <= !pslverr[s]; st <= pslverr[s] ? ERR : IDLE; end
      default: begin hready <= 1'b1; st <= IDLE; end                                // an error answer takes two clocks
    endcase
endmodule
