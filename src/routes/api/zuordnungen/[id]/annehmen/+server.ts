import { eingangAnnehmen } from '$lib/server/zuordnung/eingang';
import { eingangsAntwort } from '../antwort';
import type { RequestHandler } from './$types';

/** R2a: siehe zuordnung/eingang.ts. */
export const POST: RequestHandler = ({ params, locals }) => eingangsAntwort(locals, (k) => eingangAnnehmen(k, params.id));
