// SHA-256: the fingerprint of a message, one block of 64 bytes in 65 clocks. Give the padded blocks one by one; first = 1 begins a new message.
module sha256 (
  input  wire clk, input wire rst_n, input wire start, input wire first, input wire [511:0] block,
  output wire [255:0] hash, output reg done, output wire busy
);
  reg [31:0] h [0:7], v [0:7], w [0:15]; reg [6:0] t; reg run; reg [31:0] k;
  assign busy = run, hash = {h[0], h[1], h[2], h[3], h[4], h[5], h[6], h[7]};
  always @* case (t[5:0])
    6'd0: k = 32'h428a2f98; 6'd1: k = 32'h71374491; 6'd2: k = 32'hb5c0fbcf; 6'd3: k = 32'he9b5dba5;
    6'd4: k = 32'h3956c25b; 6'd5: k = 32'h59f111f1; 6'd6: k = 32'h923f82a4; 6'd7: k = 32'hab1c5ed5;
    6'd8: k = 32'hd807aa98; 6'd9: k = 32'h12835b01; 6'd10: k = 32'h243185be; 6'd11: k = 32'h550c7dc3;
    6'd12: k = 32'h72be5d74; 6'd13: k = 32'h80deb1fe; 6'd14: k = 32'h9bdc06a7; 6'd15: k = 32'hc19bf174;
    6'd16: k = 32'he49b69c1; 6'd17: k = 32'hefbe4786; 6'd18: k = 32'h0fc19dc6; 6'd19: k = 32'h240ca1cc;
    6'd20: k = 32'h2de92c6f; 6'd21: k = 32'h4a7484aa; 6'd22: k = 32'h5cb0a9dc; 6'd23: k = 32'h76f988da;
    6'd24: k = 32'h983e5152; 6'd25: k = 32'ha831c66d; 6'd26: k = 32'hb00327c8; 6'd27: k = 32'hbf597fc7;
    6'd28: k = 32'hc6e00bf3; 6'd29: k = 32'hd5a79147; 6'd30: k = 32'h06ca6351; 6'd31: k = 32'h14292967;
    6'd32: k = 32'h27b70a85; 6'd33: k = 32'h2e1b2138; 6'd34: k = 32'h4d2c6dfc; 6'd35: k = 32'h53380d13;
    6'd36: k = 32'h650a7354; 6'd37: k = 32'h766a0abb; 6'd38: k = 32'h81c2c92e; 6'd39: k = 32'h92722c85;
    6'd40: k = 32'ha2bfe8a1; 6'd41: k = 32'ha81a664b; 6'd42: k = 32'hc24b8b70; 6'd43: k = 32'hc76c51a3;
    6'd44: k = 32'hd192e819; 6'd45: k = 32'hd6990624; 6'd46: k = 32'hf40e3585; 6'd47: k = 32'h106aa070;
    6'd48: k = 32'h19a4c116; 6'd49: k = 32'h1e376c08; 6'd50: k = 32'h2748774c; 6'd51: k = 32'h34b0bcb5;
    6'd52: k = 32'h391c0cb3; 6'd53: k = 32'h4ed8aa4a; 6'd54: k = 32'h5b9cca4f; 6'd55: k = 32'h682e6ff3;
    6'd56: k = 32'h748f82ee; 6'd57: k = 32'h78a5636f; 6'd58: k = 32'h84c87814; 6'd59: k = 32'h8cc70208;
    6'd60: k = 32'h90befffa; 6'd61: k = 32'ha4506ceb; 6'd62: k = 32'hbef9a3f7; 6'd63: k = 32'hc67178f2;
  endcase
  function [31:0] rr(input [31:0] x, input integer n); rr = (x >> n) | (x << (32 - n)); endfunction
  function [31:0] iv(input integer i); case (i) 0: iv = 32'h6a09e667; 1: iv = 32'hbb67ae85; 2: iv = 32'h3c6ef372; 3: iv = 32'ha54ff53a; 4: iv = 32'h510e527f; 5: iv = 32'h9b05688c; 6: iv = 32'h1f83d9ab; default: iv = 32'h5be0cd19; endcase endfunction
  wire [31:0] t1 = v[7] + (rr(v[4], 6) ^ rr(v[4], 11) ^ rr(v[4], 25)) + ((v[4] & v[5]) ^ (~v[4] & v[6])) + k + w[0];
  wire [31:0] t2 = (rr(v[0], 2) ^ rr(v[0], 13) ^ rr(v[0], 22)) + ((v[0] & v[1]) ^ (v[0] & v[2]) ^ (v[1] & v[2]));
  wire [31:0] wn = w[0] + (rr(w[1], 7) ^ rr(w[1], 18) ^ (w[1] >> 3)) + w[9] + (rr(w[14], 17) ^ rr(w[14], 19) ^ (w[14] >> 10));
  integer i;
  always @(posedge clk or negedge rst_n)
    if (!rst_n) begin t <= 0; run <= 1'b0; done <= 1'b0; for (i = 0; i < 8; i = i + 1) begin h[i] <= 0; v[i] <= 0; end for (i = 0; i < 16; i = i + 1) w[i] <= 0; end
    else begin
      done <= 1'b0;
      if (!run) begin if (start) begin run <= 1'b1; t <= 0; for (i = 0; i < 16; i = i + 1) w[i] <= block[511-32*i -: 32]; for (i = 0; i < 8; i = i + 1) begin v[i] <= first ? iv(i) : h[i]; if (first) h[i] <= iv(i); end end end
      else if (t[6]) begin run <= 1'b0; done <= 1'b1; for (i = 0; i < 8; i = i + 1) h[i] <= h[i] + v[i]; end
      else begin
        t <= t + 7'd1; for (i = 0; i < 15; i = i + 1) w[i] <= w[i+1]; w[15] <= wn;
        v[7] <= v[6]; v[6] <= v[5]; v[5] <= v[4]; v[4] <= v[3] + t1; v[3] <= v[2]; v[2] <= v[1]; v[1] <= v[0]; v[0] <= t1 + t2;
      end
    end
endmodule
