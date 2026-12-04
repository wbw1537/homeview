import type { A2uiAgentMessage } from '@homeview/a2ui-kit';
import type { A2uiActionInput } from '@homeview/protocol';

export const catalogId = 'https://a2ui.org/specification/v1_0/catalogs/basic/catalog.json';
export function createCard(surfaceId: string) {
  return { version: '1.0', createSurface: { surfaceId, catalogId,
    components: [{ id: 'root', component: 'Text', text: { '@path': '/status' } }],
    dataModel: { status: 'Ready' },
  } } satisfies A2uiAgentMessage;
}
export function updateCard(surfaceId: string, value: unknown) {
  return { version: '1.0', updateDataModel: { surfaceId, path: '/status', value } } satisfies A2uiAgentMessage;
}
export function deleteCard(surfaceId: string) {
  return { version: '1.0', deleteSurface: { surfaceId } } satisfies A2uiAgentMessage;
}
export function cardAction(surfaceId: string): A2uiActionInput {
  return { version: '1.0', action: {
    name: 'apply', surfaceId, sourceComponentId: 'submit',
    timestamp: '2026-12-04T10:00:00Z', context: { enabled: true, level: 45, name: 'Kitchen' },
  } };
}
