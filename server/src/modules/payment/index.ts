// Payment module: the network's internal payment system plugs in here later.
// Until then the mock approves every payment (used by the premium store, milestone 4).

export interface PaymentResult {
  approved: boolean;
  reference: string;
}

export interface PaymentProvider {
  readonly name: string;
  charge(accountId: number, amount: number, description: string): Promise<PaymentResult>;
}

export class MockPaymentProvider implements PaymentProvider {
  readonly name = 'mock';
  private counter = 0;

  async charge(): Promise<PaymentResult> {
    this.counter += 1;
    return { approved: true, reference: `mock-${Date.now()}-${this.counter}` };
  }
}
