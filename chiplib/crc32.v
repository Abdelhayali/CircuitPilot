// CRC-32 as in Ethernet and ZIP, one byte per clock. crc is valid at any time; clear before a new message.
module crc32 (input wire clk, input wire rst_n, input wire clear, input wire valid, input wire [7:0] data, output wire [31:0] crc);
  reg [31:0] c; reg [31:0] n; integer i;
  assign crc = ~c;
  always @* begin n = c ^ {24'd0, data}; for (i = 0; i < 8; i = i + 1) n = n[0] ? (n >> 1) ^ 32'hedb88320 : n >> 1; end
  always @(posedge clk or negedge rst_n) if (!rst_n) c <= 32'hffffffff; else if (clear) c <= 32'hffffffff; else if (valid) c <= n;
endmodule
