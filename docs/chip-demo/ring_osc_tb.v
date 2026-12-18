// Testbench (simulation only): measures the frequency of the ring oscillator.
`timescale 1ps/1fs
// The design is built from library cells, which have no behaviour of their own in simulation.
// These small models give each one its typical delay on IHP 130 nm (1.2 V, 25 C).
module sg13g2_inv_1   (input A, output Y);          assign #26.4 Y = ~A;       endmodule
module sg13g2_nand2_1 (input A, input B, output Y); assign #43.0 Y = ~(A & B); endmodule
module sg13g2_buf_4   (input A, output X);          assign #60.0 X = A;        endmodule

module ring_osc_tb;
    reg  en = 0;
    wire osc;
    real t1, t2, mhz;
    integer edges = 0;
    ring_osc dut (.en(en), .osc(osc));
    always @(posedge osc) edges = edges + 1;
    initial begin
        $dumpfile("waves.vcd"); $dumpvars(1, ring_osc_tb);
        #5000 edges = 0;                          // let the chain settle after power-up
        #15000;                                   // 15 ns with en = 0: it must stand still
        if (edges == 0) $display("PASS: stopped while en = 0");
        else            $display("FAIL: it runs with en = 0");
        en = 1;
        #20000;
        @(posedge osc) t1 = $realtime;
        repeat (20) @(posedge osc);
        t2  = $realtime;
        mhz = 20.0e6 / (t2 - t1);                 // 20 periods, time in ps
        $display("period = %0.1f ps, frequency = %0.1f MHz", (t2 - t1) / 20.0, mhz);
        if (mhz > 140.0 && mhz < 150.0) $display("PASS: the ring oscillates at %0.1f MHz (target 145 MHz)", mhz);
        else                            $display("FAIL: %0.1f MHz is outside 140 to 150 MHz", mhz);
        #5000 $finish;
    end
endmodule
