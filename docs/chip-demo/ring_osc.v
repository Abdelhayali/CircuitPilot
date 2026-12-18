// Ring oscillator: an odd number of inverting stages in a loop. en = 0 stops it.
// The stages are standard cells of the IHP 130 nm library, kept as written (no optimisation).
module ring_osc #(parameter STAGES = 130) (   // inverters after the enable gate (an even number)
    input  wire en,
    output wire osc
);
    (* keep *) wire [STAGES:0] s;
    (* keep *) sg13g2_nand2_1 u_en (.A(en), .B(s[STAGES]), .Y(s[0]));
    genvar i;
    generate
        for (i = 0; i < STAGES; i = i + 1) begin : stage
            (* keep *) sg13g2_inv_1 u_inv (.A(s[i]), .Y(s[i + 1]));
        end
    endgenerate
    (* keep *) sg13g2_buf_4 u_out (.A(s[STAGES]), .X(osc));
endmodule
