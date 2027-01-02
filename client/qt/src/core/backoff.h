// Reconnect delays: 0.5 s doubling to a 30 s cap, back to the start after a success
#pragma once

class Backoff {
public:
    int next() {
        const int d = m_delay;
        m_delay = m_delay * 2 > kMax ? kMax : m_delay * 2;
        return d;
    }
    void reset() { m_delay = kMin; }
    static constexpr int kMin = 500;
    static constexpr int kMax = 30000;

private:
    int m_delay = kMin;
};
