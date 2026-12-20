import { randomUUID } from 'node:crypto';
import {
  type AIProvider,
  type ProviderRequest,
  type ProviderTurn,
  type ToolResult,
} from './provider.js';

/** Finite fixture grammar, not an LLM: "2 x DEMO-001". It never executes customer instructions. */
export class DeterministicMockProvider implements AIProvider {
  readonly name = 'mock' as const;
  async respond(req: ProviderRequest): Promise<ProviderTurn> {
    req.signal.throwIfAborted();
    const history = [...((req.state ?? []) as ToolResult[]), ...req.results];
    const calls: ProviderTurn['calls'] = [];
    let output: unknown = null;
    const result = (name: string) =>
      history.filter((r) => r.name === name).map((r) => r.result as Record<string, unknown>);
    const call = (name: string, input: unknown) =>
      calls.push({ id: `${req.agent}-${history.length}-${calls.length}`, name, input });
    const items = [...req.data.text.matchAll(/(\d+(?:\.\d{1,6})?)\s*[x×]\s*([a-zA-Z0-9_-]+)/g)]
      .slice(0, 20)
      .map((m) => ({ query: m[2]!, quantity: m[1]! }));
    switch (req.agent) {
      case 'ORCHESTRATOR':
        output = {
          agent: req.agent,
          classification: items.length ? 'SALES_REQUEST' : 'OTHER',
          selectedAgents: items.length
            ? ['SALES', 'CRM', 'QUOTATION', 'VERIFICATION', 'COMMUNICATION']
            : [],
          decision: 'Classified using the deterministic fixture grammar.',
          missingInformation: items.length ? [] : ['Provide a request such as 2 x DEMO-001.'],
        };
        break;
      case 'SALES': {
        const found = result('searchProducts');
        if (found.length < items.length) {
          call('searchProducts', { query: items[found.length]!.query });
          break;
        }
        const resolved = items.map((item, i) => ({
          ...item,
          productId:
            ((found[i]?.products ?? []) as { id: string }[]).length === 1
              ? (found[i]!.products as { id: string }[])[0]!.id
              : null,
        }));
        const inventory = result('checkInventory');
        const valid = resolved.filter((item) => item.productId !== null);
        if (inventory.length < valid.length) {
          const item = valid[inventory.length]!;
          call('checkInventory', { productId: item.productId, quantity: item.quantity });
          break;
        }
        output = {
          agent: req.agent,
          items: resolved,
          decision: 'Resolved exact catalog matches and checked inventory.',
          missingInformation: resolved.some((i) => !i.productId)
            ? ['Product match is missing or ambiguous.']
            : inventory.some((v) => v.status === 'INSUFFICIENT')
              ? ['Insufficient inventory.']
              : [],
        };
        break;
      }
      case 'CRM': {
        const customer = result('findCustomer')[0];
        if (!customer) {
          call('findCustomer', { email: req.data.senderEmail });
          break;
        }
        const lead = result('createLead')[0];
        if (!lead) {
          call('createLead', {
            customerId: customer.customerId,
            summary: 'Inbound quotation enquiry.',
          });
          break;
        }
        output = {
          agent: req.agent,
          customerId: customer.customerId,
          leadId: lead.leadId,
          customerProposal: customer.customerId
            ? null
            : { name: 'Proposed customer', email: req.data.senderEmail },
          decision:
            'Linked the existing customer or proposed human setup; recorded the enquiry lead.',
          missingInformation: customer.customerId
            ? []
            : ['An authorized human must create or disambiguate the customer.'],
        };
        break;
      }
      case 'QUOTATION': {
        const calculation = result('calculateQuotation')[0];
        if (!calculation) {
          call('calculateQuotation', {
            items: req.data.handoffs.SALES!.items.map((item) => ({
              productId: item.productId,
              quantity: item.quantity,
            })),
          });
          break;
        }
        const quote = result('createDraftQuotation')[0];
        if (!quote) {
          call('createDraftQuotation', { calculationId: calculation.calculationId });
          break;
        }
        output = {
          agent: req.agent,
          quotationId: quote.quotationId,
          decision: 'Prepared a backend-priced draft quotation.',
          missingInformation: [],
        };
        break;
      }
      case 'VERIFICATION': {
        const approval = result('requestHumanApproval')[0];
        if (!approval) {
          call('requestHumanApproval', { quotationId: req.data.handoffs.QUOTATION!.quotationId });
          break;
        }
        output = {
          agent: req.agent,
          readyForApproval: true,
          approvalId: approval.approvalId,
          findings: [],
          decision: 'Backend validation passed; requested human review.',
          missingInformation: [],
        };
        break;
      }
      case 'COMMUNICATION': {
        const draft = result('draftEmail')[0];
        if (!draft) {
          call('draftEmail', {
            quotationId: req.data.handoffs.QUOTATION!.quotationId,
            tone: 'PROFESSIONAL',
            closing: 'THANK_YOU',
          });
          break;
        }
        output = {
          agent: req.agent,
          draftId: draft.draftId,
          decision: 'Prepared an approved, unsent response using trusted quotation content.',
          missingInformation: [],
        };
        break;
      }
    }
    return {
      calls,
      output,
      usage: { inputTokens: 100, outputTokens: Math.min(100, req.maxOutputTokens) },
      responseId: `mock-${randomUUID()}`,
      state: history,
    };
  }
}
