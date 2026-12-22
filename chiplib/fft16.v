// FFT of 16 complex points, 16 bits, one butterfly per clock (32 clocks). The result is divided by 16.
// Load the samples with wr (in order), start, and read the frequencies with raddr (in order) after done.
module fft16 (
  input  wire clk, input wire rst_n,
  input  wire wr, input wire [3:0] waddr, input wire signed [15:0] wre, input wire signed [15:0] wim,
  input  wire start, output reg done, output wire busy,
  input  wire [3:0] raddr, output wire signed [15:0] rre, output wire signed [15:0] rim
);
  reg signed [15:0] re [0:15], im [0:15]; reg run; reg [1:0] s; reg [2:0] k;
  assign busy = run, rre = re[raddr], rim = im[raddr];
  // stage s joins points that are 2^s apart; the samples are stored in bit-reversed order
  wire [3:0] ia = (s == 0) ? {k, 1'b0} : (s == 1) ? {k[2:1], 1'b0, k[0]} : (s == 2) ? {k[2], 1'b0, k[1:0]} : {1'b0, k};
  wire [3:0] ib = ia | (4'd1 << s);
  wire [2:0] tw = (s == 0) ? 3'd0 : (s == 1) ? {k[0], 2'b00} : (s == 2) ? {k[1:0], 1'b0} : k;
  reg signed [15:0] c, d;                                         // cos and -sin of tw x 22.5 degrees, 16384 = 1.0
  always @* case (tw)
    3'd0: begin c = 16384;  d = 0;      end  3'd1: begin c = 15137;  d = -6270;  end
    3'd2: begin c = 11585;  d = -11585; end  3'd3: begin c = 6270;   d = -15137; end
    3'd4: begin c = 0;      d = -16384; end  3'd5: begin c = -6270;  d = -15137; end
    3'd6: begin c = -11585; d = -11585; end  default: begin c = -15137; d = -6270; end
  endcase
  wire signed [32:0] pr = re[ib] * c - im[ib] * d + 33'sd8192, pi = re[ib] * d + im[ib] * c + 33'sd8192;
  wire signed [17:0] tr = pr >>> 14, ti = pi >>> 14;
  wire signed [17:0] ar = re[ia] + tr + 18'sd1, ai = im[ia] + ti + 18'sd1, br = re[ia] - tr + 18'sd1, bi = im[ia] - ti + 18'sd1;
  wire [3:0] rev = {waddr[0], waddr[1], waddr[2], waddr[3]};
  always @(posedge clk)
    if (run) begin re[ia] <= ar[16:1]; im[ia] <= ai[16:1]; re[ib] <= br[16:1]; im[ib] <= bi[16:1]; end
    else if (wr) begin re[rev] <= wre; im[rev] <= wim; end
  always @(posedge clk or negedge rst_n)
    if (!rst_n) begin run <= 1'b0; s <= 0; k <= 0; done <= 1'b0; end
    else begin done <= run && (&s) && (&k); if (start) begin run <= 1'b1; s <= 0; k <= 0; end else if (run) begin k <= k + 3'd1; if (&k) begin s <= s + 2'd1; if (&s) run <= 1'b0; end end end
endmodule
