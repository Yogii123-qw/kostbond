# Stellar testnet proof, 25 Dec 2026

Throwaway testnet accounts only. No mainnet funds, no owner wallet.
Agreement ID: kostbond-testnet-20261225-room-1
Tenant: GDTS76KICCNMJ2R4Q66WL2YVGTXWC6RN7H4QJTRTZ2CGQKSRQGTXNWTM
Landlord: GBZES2LSC6MB7FSLV75I2UEWVK3TC3DQ2FSU2HA2R6PLBVKPDKOCRVXT
Arbiter: GCQBMXYCD47W665O7RQWHQXRNSANAOFBEMH2SAQLAZFFOZMUMCQN6OQP
Escrow: GCXOX4RL3E6RCWSTQWC5CD4ODY5CF6RZILRSHL2EVF4JP67OT4ZQREVX

Terms: deposit 100 XLM testnet, deduction cap 20 XLM, rent month 1
50 XLM, release split 95 XLM to tenant and 5 XLM to landlord.
Escrow master weight 0, thresholds 2, tenant landlord arbiter weight 1
each, pre-authorized deadline refund weight 2. Release and deadline
refund share sequence 27584676566663170, so both can never land.
Pre-authorized refund hash: 2e18ac6fcab493bb863705489a192c116cae724f1f3b3a489d2f532e2e116186

Transactions, all successful on Horizon testnet and open on the
StellarExpert testnet explorer:
- create-escrow: bd230406a3262746bb373e36c0d045721a4ee675f222ab3377f5a1f689c6a297 ledger 6422558 https://stellar.expert/explorer/testnet/tx/bd230406a3262746bb373e36c0d045721a4ee675f222ab3377f5a1f689c6a297
- escrow-setup: 2cfecafa1bb9ec20d99673debe155b52294921592bf6eee5f3dcda4cbabf9abe ledger 6422559 https://stellar.expert/explorer/testnet/tx/2cfecafa1bb9ec20d99673debe155b52294921592bf6eee5f3dcda4cbabf9abe
- deposit: 834a39dfebc92b65d1e32046378f32195eb3d95cd1822f0d2efac8ed2a0a63d3 ledger 6422560 https://stellar.expert/explorer/testnet/tx/834a39dfebc92b65d1e32046378f32195eb3d95cd1822f0d2efac8ed2a0a63d3
- rent-month-1: 95da66ae5cdac50b1f50f3be548dab1b2e4d1a5d8831e1d977704a709ad7f7eb ledger 6422561 https://stellar.expert/explorer/testnet/tx/95da66ae5cdac50b1f50f3be548dab1b2e4d1a5d8831e1d977704a709ad7f7eb
- evidence-anchor: cf75d8a6fedd12de53c65ab4d088f07760b84a49a2c1b882d4571786418f44e4 ledger 6422562 https://stellar.expert/explorer/testnet/tx/cf75d8a6fedd12de53c65ab4d088f07760b84a49a2c1b882d4571786418f44e4
- release: ad13e27c2fb1e994d22ad40de3e75999db82fb19a50a08a6810dea15ed86ce42 ledger 6422563 https://stellar.expert/explorer/testnet/tx/ad13e27c2fb1e994d22ad40de3e75999db82fb19a50a08a6810dea15ed86ce42

Evidence anchor head hash: 97eec10c195b6d20fd1cc974caeb3b54282577c6c463b4ae7ca688e6f4a3b840
Rent proof verified: true, months 1, on time 1.
Escrow balance after release: 9.9999400 XLM testnet dust from the
10 XLM starting balance, known limit. Two of three signers can sweep it.
Secrets were held only in process memory and never written to disk,
the repository, the video, or any report.
