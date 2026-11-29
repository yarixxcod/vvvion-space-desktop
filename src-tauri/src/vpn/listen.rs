/// `dwLocalAddr` / `dwLocalPort` from `MIB_TCPROW_OWNER_PID` are network-order.
/// The address DWORD's in-memory bytes are the IPv4 octets; the port is a
/// big-endian u16 in the low half of the DWORD.
#[cfg_attr(not(windows), allow(dead_code))]
pub fn row_is_loopback(local_addr: u32, local_port: u32, port: u16) -> bool {
    local_addr.to_ne_bytes() == [127, 0, 0, 1] && u16::from_be(local_port as u16) == port
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn matches_only_our_loopback_port() {
        let addr = u32::from_ne_bytes([127, 0, 0, 1]);
        let port_bits = u32::from(2080u16.to_be());
        assert!(row_is_loopback(addr, port_bits, 2080));
        assert!(!row_is_loopback(addr, port_bits, 2081));
        assert!(!row_is_loopback(u32::from_ne_bytes([8, 8, 8, 8]), port_bits, 2080));
    }
}
