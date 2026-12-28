'use server'

import { after } from 'next/server'

import { NotAuthorisedError, requireOperatorForAction } from '@/lib/auth/authorize'
import {
  validateCategoryInput,
  type CategoryDraftInput,
} from '@/lib/categories/validation'
import { ConsoleError, createDraftFromPhotos, detachPhoto, saveDraft, type DraftSaveInput } from '@/lib/console/mutations'
import {
  describeBlocks,
  publishDraftForOperator,
  PublishInProgressError,
  reserveDraftIdentity,
} from '@/lib/console/publish'
import { pushDraftToShopifyInBackground } from '@/lib/console/shopify-push'
import { loadDraftLabelOffer, markDraftLabelsPrinted } from '@/lib/console/draft-labels'
import { labelDraftDesign } from '@/lib/design-tags/server'
import {
  loadColourSuggestions,
  loadCatalog,
  loadDraft,
  loadPhotos,
  loadQueue,
} from '@/lib/console/queue'
import type {
  ColourSuggestion,
  CategoryOption,
  DraftDetail,
  PhotoSize,
  PhotoSummary,
  QueueSnapshot,
} from '@/lib/console/types'
import { PublishBlockedError, type PublishBlock } from '@/lib/publish/validate'
import {
  beginManualUpload,
  finalizeManualUpload,
  type BeginManualUploadInput,
  type ManualUploadTicket,
} from '@/lib/manual-upload/server'
import { ShopifyClient } from '@/lib/shopify/client'
import { deleteProduct, readProductByHandle } from '@/lib/shopify/product-set'
import { supabaseServer } from '@/lib/supabase/server'
import { setAgentSupersession } from '@/lib/agent-intake/server'
import { requestReenhance } from '@/lib/agent-jobs/server'
import { editPhotoSize } from '@/lib/sizes/server'
import { parseSizeEdit } from '@/lib/sizes/text'

/**
 * Every mutation the console can make, and the only way the browser reaches the
 * database.
 *
 * TWO THINGS EVERY ACTION IN HERE DOES, WITHOUT EXCEPTION:
 *
 *   1. `requireOperatorForAction()` first. A server action is a public POST
 *      endpoint with a generated name — it is NOT protected by the page that
 *      renders its button. "The console already checked" is not a check.
 *   2. It takes ids, never records. A draft's price arrives as a number to store;
 *      what actually gets published is re-read from the database inside
 *      publishProduct(). Nothing the browser says about a draft is trusted as the
 *      thing to publish.
 *
 * Actions return a result rather than throwing, because every failure here has
 * an operator-facing sentence attached to it and a thrown error in a server
 * action reaches the browser as "an error occurred" (DESIGN.md · Language).
 */

export type ActionErrorKind = 'auth' | 'blocked' | 'conflict' | 'error'

export interface ActionError {
  readonly kind: ActionErrorKind
  /** Written for the operator. Safe to render. */
  readonly message: string
  /** For the Details expander. May name SQLSTATEs and tables; never secrets. */
  readonly detail: string | null
  readonly retryable: boolean
  /** Present for `blocked`: every reason at once, each naming its field. */
  readonly blocks: readonly PublishBlock[]
  /**
   * D151: this request created the draft and a later step failed. The browser
   * opens that draft, so the next click saves it instead of trying to create
   * a second one from photographs that have already left Pending.
   */
  readonly createdDraftId?: string
}

export type ActionResult<T> =
  | { readonly ok: true; readonly data: T }
  | { readonly ok: false; readonly error: ActionError }

function failure(kind: ActionErrorKind, message: string, detail: string | null, retryable: boolean, blocks: readonly PublishBlock[] = []): ActionResult<never> {
  return { ok: false, error: { kind, message, detail, retryable, blocks } }
}

/**
 * Turns anything thrown into something an operator can act on.
 *
 * The generic branch is deliberately vague about the cause and specific about
 * the consequence: an unknown error must never imply that data was saved.
 */
function toActionError(cause: unknown): ActionResult<never> {
  if (cause instanceof DraftCreatedError) {
    const result = toActionError(cause.cause)
    return result.ok ? result : { ok: false, error: { ...result.error, createdDraftId: cause.draftId } }
  }
  if (cause instanceof NotAuthorisedError) {
    return failure('auth', cause.message, null, false)
  }
  if (cause instanceof PublishBlockedError) {
    return failure(
      'blocked',
      'This product is not ready to publish. Nothing was sent to Shopify and no SKU was reserved.',
      null,
      true,
      cause.blocks,
    )
  }
  if (cause instanceof PublishInProgressError) {
    return failure('conflict', cause.message, null, true)
  }
  if (cause instanceof ConsoleError) {
    return failure(cause.retryable ? 'conflict' : 'error', cause.operatorMessage, cause.detail, cause.retryable)
  }
  const detail = cause instanceof Error ? cause.message : String(cause)
  console.error('console action failed:', detail)
  return failure(
    'error',
    'Something went wrong and this change was not saved. Nothing was published. Try again — if it keeps happening, show the details to whoever runs Loupe.',
    detail,
    true,
  )
}

async function withOperator<T>(run: (operator: Awaited<ReturnType<typeof requireOperatorForAction>>) => Promise<T>): Promise<ActionResult<T>> {
  try {
    return { ok: true, data: await run(await requireOperatorForAction()) }
  } catch (cause) {
    return toActionError(cause)
  }
}

export interface QueueRefresh {
  readonly queue: QueueSnapshot
  readonly categories: readonly CategoryOption[]
}

/**
 * The queue AND the categories, because `CategoryOption.lastNumber` is
 * `sku_counters.last_number` and the "will publish as" preview is that plus one.
 *
 * The counter moves without this browser doing anything: every Save draft
 * reserves the next number inside the save request (D107), and D102 webhooks
 * raise it whenever somebody creates a product in Shopify admin. Seeding
 * `categories` once from the page render and never re-reading it froze the
 * preview, so two drafts in a row were shown the same SKU while the database
 * correctly issued different ones — the preview lied, never `next_sku()`.
 *
 * The extra cost is three small unsigned reads next to a queue snapshot that
 * already presigns every thumbnail.
 */
export async function refreshQueueAction(): Promise<ActionResult<QueueRefresh>> {
  return withOperator(async () => {
    const [queue, catalog] = await Promise.all([loadQueue(), loadCatalog()])
    return { queue, categories: catalog.categories }
  })
}

export interface ShopifyTaxonomyOption {
  readonly id: string
  readonly name: string
  readonly fullName: string
}

interface TaxonomyCategoryNode extends ShopifyTaxonomyOption {
  readonly isLeaf: boolean
}

/**
 * Searches Shopify's own current taxonomy rather than making the operator type
 * or Loupe guess an opaque category id. Results are read-only and limited to
 * leaf categories that Shopify permits on a product.
 */
export async function searchShopifyTaxonomyAction(
  rawSearch: string,
): Promise<ActionResult<readonly ShopifyTaxonomyOption[]>> {
  return withOperator(async () => {
    const search = rawSearch.trim().replace(/\s+/gu, ' ')
    if (search.length < 2 || search.length > 80) {
      throw new ConsoleError(
        'Enter at least two characters to search Shopify product categories.',
        null,
        false,
      )
    }

    const client = new ShopifyClient()
    const data = await client.graphql<{
      taxonomy: { categories: { nodes: readonly TaxonomyCategoryNode[] } }
    }>(
      `query ConsoleTaxonomySearch($search: String!) {
        taxonomy {
          categories(first: 20, search: $search) {
            nodes { id name fullName isLeaf }
          }
        }
      }`,
      { search },
    )

    return data.taxonomy.categories.nodes
      .filter((category) => category.isLeaf)
      .slice(0, 12)
      .map(({ id, name, fullName }) => ({ id, name, fullName }))
  })
}

/** Creates the category and its independent SKU sequence as one transaction. */
export async function createCategoryAction(
  input: CategoryDraftInput,
): Promise<ActionResult<CategoryOption>> {
  return withOperator(async (operator) => {
    const parsed = validateCategoryInput(input)
    if (!parsed.ok) throw new ConsoleError(parsed.message, null, false)

    // The browser selected this id from search results, but the browser is not
    // an authority. Re-read it from Shopify and require a product-assignable
    // leaf category before storing it.
    const client = new ShopifyClient()
    const taxonomy = await client.graphql<{ node: TaxonomyCategoryNode | null }>(
      `query ConsoleTaxonomyCategory($id: ID!) {
        node(id: $id) {
          ... on TaxonomyCategory { id name fullName isLeaf }
        }
      }`,
      { id: parsed.value.shopifyTaxonomyCategoryId },
    )
    if (!taxonomy.node?.isLeaf || taxonomy.node.id !== parsed.value.shopifyTaxonomyCategoryId) {
      throw new ConsoleError(
        'That Shopify product category is no longer available. Search and choose another one.',
        null,
        true,
      )
    }

    const { data: categoryId, error } = await supabaseServer().rpc('create_console_category', {
      p_name: parsed.value.name,
      p_sku_prefix: parsed.value.skuPrefix,
      p_title_pattern: parsed.value.titlePattern,
      p_shopify_tag: parsed.value.shopifyTag,
      p_shopify_taxonomy_category_id: parsed.value.shopifyTaxonomyCategoryId,
      p_actor: operator.email,
    })
    if (error) {
      throw new ConsoleError(
        error.hint?.trim() || 'The new category could not be created.',
        [error.code, error.message].filter(Boolean).join(' · '),
        false,
      )
    }

    const catalog = await loadCatalog()
    const category = catalog.categories.find((option) => option.id === categoryId)
    if (!category) {
      throw new Error(`create_console_category returned ${String(categoryId)}, but it was not readable`)
    }
    return category
  })
}

/**
 * Creates a short-lived, single-object R2 upload URL. The browser writes the
 * ready image directly to the private bucket so Vercel's request-body ceiling
 * cannot truncate a photographer's full-resolution file.
 */
export async function beginManualUploadAction(
  input: BeginManualUploadInput,
): Promise<ActionResult<ManualUploadTicket>> {
  return withOperator((operator) => beginManualUpload(operator, input))
}

/**
 * Verifies the bytes and atomically makes the ready image visible in Pending.
 *
 * Returns only the intake id: the multi-file upload queue finalises several
 * files concurrently, and each carrying a full queue snapshot made
 * every completion pay for a whole grid re-sign. The client refreshes the
 * queue once, debounced, as completions land.
 */
export async function finalizeManualUploadAction(
  uploadId: string,
): Promise<ActionResult<{ intakeFileId: string }>> {
  return withOperator(async (operator) => {
    const intakeFileId = await finalizeManualUpload(operator, uploadId)
    return { intakeFileId }
  })
}

/**
 * The cheap poll: two counters, no rows and no image URLs. The console asks
 * for this every few seconds while Drive intake is moving and only pays for a
 * full `refreshQueueAction()` when the counters say something actually finished.
 */

/**
 * Versions and full-size images for photographs the operator has selected but
 * not yet grouped. Signed per selection rather than per tile, so reviewing one
 * product never costs twenty full-resolution downloads.
 */
export async function previewPhotosAction(
  intakeFileIds: readonly string[],
): Promise<ActionResult<readonly PhotoSummary[]>> {
  return withOperator(() => loadPhotos(intakeFileIds))
}

/** More than the Pending grid ever shows; a longer list is not a click in the console. */
const DELETE_REQUEST_LIMIT = 500

export interface DeletePhotosResult {
  readonly deleted: readonly string[]
  readonly failed: readonly { readonly intakeFileId: string; readonly error: ActionError }[]
}

/**
 * Permanently removes one ungrouped queue photograph. The database claim
 * runs first and wins the grouping race; grouped, published, or historically
 * Shopify-sent photographs are refused before Drive or R2 is touched.
 */
async function deleteUngroupedPhoto(
  intakeFileId: string,
  actor: string,
  discardHeldIntake: (intakeFileId: string, actor: string) => Promise<unknown>,
): Promise<void> {
  const { error } = await supabaseServer().rpc('prepare_console_photo_delete', {
    p_intake_file_id: intakeFileId,
    p_actor: actor,
  })
  if (error) {
    throw new ConsoleError(
      error.hint || 'That photograph cannot be deleted from the console.',
      [error.code, error.message].filter(Boolean).join(' · '),
      error.code === '55000',
    )
  }

  try {
    await discardHeldIntake(intakeFileId, actor)
  } catch (cause) {
    throw new ConsoleError(
      'The photograph could not be fully deleted. Open Tracking and press Discard to finish it.',
      cause instanceof Error ? cause.message : String(cause),
      true,
    )
  }
}

/**
 * Deletes every photograph of one click in ONE request (2026-11-19). The browser
 * sends server actions one after another, so a request per photograph left a
 * reload free to cancel every delete that had not started: twenty tiles left
 * the screen and came back. Once this request reaches the server it finishes,
 * whatever the page does. One refusal does not stop the others; each is reported.
 */
export async function deleteUngroupedPhotosAction(
  intakeFileIds: readonly string[],
): Promise<ActionResult<DeletePhotosResult>> {
  return withOperator(async (operator) => {
    const ids = [...new Set(intakeFileIds)]
    if (ids.length > DELETE_REQUEST_LIMIT) {
      throw new ConsoleError(`Delete at most ${DELETE_REQUEST_LIMIT} photographs at a time.`, null, false)
    }
    const deleted: string[] = []
    const failed: { intakeFileId: string; error: ActionError }[] = []
    const pending = [...ids]
    const { discardHeldIntake } = await import('@/lib/tracking/discard')
    // Bounded: enough to be quick, never a stampede of R2 cleanups.
    await Promise.all(
      Array.from({ length: Math.min(4, pending.length) }, async () => {
        for (let id = pending.shift(); id !== undefined; id = pending.shift()) {
          try {
            await deleteUngroupedPhoto(id, operator.email, discardHeldIntake)
            deleted.push(id)
          } catch (cause) {
            const result = toActionError(cause)
            if (!result.ok) failed.push({ intakeFileId: id, error: result.error })
          }
        }
      }),
    )
    // No queue snapshot: the client removed the tiles at the click.
    const order = new Map(ids.map((id, index) => [id, index]))
    const byRequestOrder = (x: string, y: string) => (order.get(x) ?? 0) - (order.get(y) ?? 0)
    return {
      deleted: deleted.sort(byRequestOrder),
      failed: failed.sort((x, y) => byRequestOrder(x.intakeFileId, y.intakeFileId)),
    }
  })
}

export async function colourSuggestionsAction(
  categoryId: string,
): Promise<ActionResult<readonly ColourSuggestion[]>> {
  return withOperator(() => loadColourSuggestions(categoryId))
}

export interface DraftBundle {
  readonly draft: DraftDetail
  readonly colours: readonly ColourSuggestion[]
  readonly blocks: readonly PublishBlock[]
}

async function bundle(draftId: string, allowZeroStock: boolean): Promise<DraftBundle> {
  const draft = await loadDraft(draftId)
  if (!draft) throw new ConsoleError('That product draft no longer exists.', null, false)
  const [colours, blocks] = await Promise.all([
    loadColourSuggestions(draft.categoryId),
    describeBlocks(draftId, allowZeroStock),
  ])
  return { draft, colours, blocks }
}

export async function openDraftAction(
  draftId: string,
  allowZeroStock = false,
): Promise<ActionResult<DraftBundle>> {
  return withOperator(() => bundle(draftId, allowZeroStock))
}

export async function detachPhotoAction(
  draftId: string,
  intakeFileId: string,
): Promise<ActionResult<{ bundle: DraftBundle; queue: QueueSnapshot }>> {
  return withOperator(async (operator) => {
    await detachPhoto(operator, draftId, intakeFileId)
    return { bundle: await bundle(draftId, false), queue: await loadQueue() }
  })
}

/**
 * D142: the operator accepted the agent's restock suggestion — this draft replaces `sku`,
 * which is archived once the new product is published (or withdraws that). Only the mark
 * is stored here; the archive itself runs after publish through the existing supersession.
 */
export async function setDraftSupersessionAction(
  draftId: string,
  sku: string,
  enable: boolean,
): Promise<ActionResult<DraftBundle>> {
  return withOperator(async (operator) => {
    await setAgentSupersession(operator, draftId, sku, enable)
    return bundle(draftId, false)
  })
}

/**
 * D145: "Re-enhance" — one photograph of this draft goes back to Claude with the operator's note.
 * The redo job is queued at once; the bundle returns with the photograph marked "re-enhancing".
 */
export async function requestReenhanceAction(
  draftId: string,
  intakeFileId: string,
  note: string,
): Promise<ActionResult<DraftBundle>> {
  return withOperator(async (operator) => {
    const current = await bundle(draftId, false)
    const photo = current.draft.photos.find((p) => p.intakeFileId === intakeFileId)
    if (!photo) throw new ConsoleError('That photograph is not part of this product.', null, false)
    await requestReenhance(operator, intakeFileId, note, photo.filename)
    return bundle(draftId, false)
  })
}

/** D241: the size read from a photograph's ruler, in a person's words; null takes the measured one back. */
export async function editPhotoSizeAction(phonePhotoId: string, text: string | null): Promise<ActionResult<PhotoSize>> {
  return withOperator((operator) => {
    try {
      return editPhotoSize(operator, phonePhotoId, parseSizeEdit(text))
    } catch (cause) {
      throw new ConsoleError(cause instanceof Error ? cause.message : 'That size cannot be used.', null, false)
    }
  })
}

export interface SaveDraftRequest extends Omit<DraftSaveInput, 'draftId'> {
  /**
   * Null while the product is still a selection of photographs. The draft is
   * then created from `photoIds` inside this same request (D151).
   */
  readonly draftId: string | null
  readonly photoIds?: readonly string[]
  readonly allowZeroStock: boolean
}

/** A failure after this request had already created its draft. */
class DraftCreatedError extends Error {
  constructor(
    readonly draftId: string,
    override readonly cause: unknown,
  ) {
    super('A step failed after the draft was created.')
  }
}

/**
 * D151: the draft is created inside the request that saves or publishes it.
 *
 * Grouping used to be a request of its own (`groupPhotosAction`), and the
 * browser sent the operator's typing only after that reply. A reload, a closed
 * tab or a dropped connection between the two left an empty draft — no SKU, no
 * price, nothing in Shopify — and the typing existed nowhere (2026-08-17,
 * 2026-10-13). One request cannot be split by anything the browser does: it
 * either reaches the server and runs to the end, or nothing is created.
 */
async function withRequestedDraft<T>(
  operator: Awaited<ReturnType<typeof requireOperatorForAction>>,
  request: SaveDraftRequest,
  run: (input: DraftSaveInput, created: boolean) => Promise<T>,
): Promise<T> {
  if (request.draftId !== null) return run({ ...request, draftId: request.draftId }, false)
  const draftId = await createDraftFromPhotos(operator, request.categoryId, request.photoIds ?? [])
  try {
    // Made a moment ago by this request: there is no earlier `updated_at` to compare.
    return await run({ ...request, draftId, expectedUpdatedAt: null }, true)
  } catch (cause) {
    throw new DraftCreatedError(draftId, cause)
  }
}

/**
 * Corrects a drafted product's category AFTER its SKU was reserved (D101).
 *
 * Order matters and every step is guarded:
 *  1. If the draft reached Shopify, the recorded DRAFT product is read back by
 *     its frozen handle and deleted — but only if it is still the product
 *     Loupe recorded and still a DRAFT. A product someone activated in admin
 *     is live retail and is never touched.
 *  2. `release_draft_identity` frees the number into the per-prefix pool and
 *     clears the frozen identity, requiring the deleted product id as proof.
 *  3. The category moves. The next Draft/Publish reserves from the new
 *     category's sequence (draining that pool first).
 */
export async function changeDraftCategoryAction(
  draftId: string,
  newCategoryId: string,
): Promise<ActionResult<{ bundle: DraftBundle }>> {
  return withOperator(async (operator) => {
    const db = supabaseServer()
    const { data: draft, error: readError } = await db
      .from('product_drafts')
      .select(
        'id, status, category_id, custom_material, reserved_sku, reserved_handle, shopify_product_id, publish_lease_expires_at',
      )
      .eq('id', draftId)
      .maybeSingle<{
        id: string
        status: string
        category_id: string
        custom_material: string | null
        reserved_sku: string | null
        reserved_handle: string | null
        shopify_product_id: string | null
        publish_lease_expires_at: string | null
      }>()
    if (readError || !draft) {
      throw new ConsoleError('That product draft no longer exists.', readError?.message ?? null, false)
    }
    if (draft.status === 'published') {
      throw new ConsoleError(
        'This product is published — its SKU is spent forever and its category cannot change.',
        null,
        false,
      )
    }
    if (
      draft.publish_lease_expires_at !== null &&
      new Date(draft.publish_lease_expires_at).getTime() > Date.now()
    ) {
      throw new ConsoleError(
        'A publish or Shopify draft push is in flight for this product. Wait for it to finish, then change the category.',
        null,
        true,
      )
    }
    if (draft.category_id === newCategoryId) {
      return { bundle: await bundle(draftId, false) }
    }

    if (draft.reserved_sku) {
      let deletedShopifyProductId: string | null = null
      if (draft.shopify_product_id && draft.reserved_handle) {
        const shopify = new ShopifyClient()
        const product = await readProductByHandle(shopify, draft.reserved_handle)
        if (!product) {
          // Already gone (deleted in admin). The recorded id is the proof value.
          deletedShopifyProductId = draft.shopify_product_id
        } else if (product.id !== draft.shopify_product_id) {
          throw new ConsoleError(
            'The Shopify product at this handle is not the one Loupe created. Nothing was changed — resolve it in Shopify admin first.',
            `handle ${draft.reserved_handle}: recorded ${draft.shopify_product_id}, found ${product.id}`,
            false,
          )
        } else if (product.status === 'ACTIVE') {
          throw new ConsoleError(
            'This product is live in Shopify (someone published it in admin). Loupe will not delete a live listing — unpublish it in Shopify first, or keep the category.',
            null,
            false,
          )
        } else {
          await deleteProduct(shopify, product.id)
          deletedShopifyProductId = product.id
        }
      }

      const { error: releaseError } = await db.rpc('release_draft_identity', {
        p_draft_id: draftId,
        p_actor: operator.email,
        p_deleted_shopify_product_id: deletedShopifyProductId,
      })
      if (releaseError) {
        throw new ConsoleError(
          releaseError.hint?.trim() || 'The reserved SKU could not be freed.',
          [releaseError.code, releaseError.message].filter(Boolean).join(' · '),
          releaseError.code === '55000',
        )
      }
    }

    // D185: the old category's own material (its default, or one of its choices such as a bag's
    // print) leaves with it, as in the editor's category switch. Anything else stays.
    const { data: oldCategory } = await db
      .from('categories')
      .select('default_material, material_choices')
      .eq('id', draft.category_id)
      .maybeSingle<{ default_material: string | null; material_choices: string[] | null }>()
    const oldCategorysMaterial =
      draft.custom_material !== null &&
      (draft.custom_material === oldCategory?.default_material ||
        Boolean(oldCategory?.material_choices?.includes(draft.custom_material)))

    const { error: moveError } = await db
      .from('product_drafts')
      // D183: a sub-category belongs to the old category (composite key); the new one starts without.
      .update({
        category_id: newCategoryId,
        subcategory_id: null,
        ...(oldCategorysMaterial ? { custom_material: null } : {}),
      })
      .eq('id', draftId)
      .in('status', ['assembling', 'failed'])
    if (moveError) {
      throw new ConsoleError(
        'The category could not be changed.',
        [moveError.code, moveError.message].filter(Boolean).join(' · '),
        true,
      )
    }
    await db.from('events').insert({
      entity_type: 'product_draft',
      entity_id: draftId,
      event: 'draft.category_changed',
      detail: {
        from_category_id: draft.category_id,
        to_category_id: newCategoryId,
        freed_sku: draft.reserved_sku,
        cleared_material: oldCategorysMaterial ? draft.custom_material : null,
      },
      actor: operator.email,
    })

    return { bundle: await bundle(draftId, false) }
  })
}

export async function saveDraftAction(
  request: SaveDraftRequest,
): Promise<ActionResult<{ bundle: DraftBundle; queue: QueueSnapshot | null }>> {
  return withOperator((operator) => withRequestedDraft(operator, request, async (input, created) => {
    const draftId = input.draftId
    await saveDraft(operator, input)

    /**
     * D107: the SKU, title and handle are reserved HERE, inside the click,
     * so the bundle returned below carries the identity `next_sku()` actually
     * issued instead of a prediction. The operator writes these numbers on
     * physical tags; between the old post-response reservation and the queue
     * refresh moving `lastNumber`, the editor used to show reserved + 1.
     *
     * The typing is already saved above, so a reservation failure loses
     * nothing — it reports, and pressing Save draft again retries.
     */
    try {
      await reserveDraftIdentity(draftId, operator)
    } catch (cause) {
      // D183: a missing sub-category is a block like Publish's, shown under its field.
      if (cause instanceof PublishBlockedError) throw cause
      throw new ConsoleError(
        'The typing was saved, but a SKU could not be reserved, so nothing went to Shopify yet. Press Save draft again.',
        cause instanceof Error ? cause.message : String(cause),
        true,
      )
    }

    /**
     * D60 (supersedes D7): Save Draft also puts the product in Shopify with
     * status DRAFT, so an unfinished piece is visible to the team there rather
     * than only inside Loupe.
     *
     * The Shopify half runs after the response — the same `after` pattern the
     * redo path uses — because a full `productSet` round trip inside the click
     * froze the console for seconds per draft. The operator's typing is already
     * safely in Postgres; `pushDraftToShopifyInBackground` records the outcome
     * on the draft row and as live events, and the next save retries by the
     * same reserved handle (hard rule 2).
     */
    after(async () => {
      await pushDraftToShopifyInBackground(
        draftId,
        operator,
        request.allowZeroStock,
      ).catch(() => undefined)
    })

    return {
      bundle: await bundle(draftId, request.allowZeroStock),
      // D151: the photographs this request grouped have left Pending, and the reply says so.
      queue: created ? await loadQueue() : null,
    }
  }))
}

/**
 * Persists what the operator has typed WITHOUT touching Shopify.
 *
 * Autosave uses this rather than `saveDraftAction`, which since D60 also pushes
 * a real product to Shopify and reserves a SKU. Doing that on a debounce timer
 * would create Shopify products from half-typed forms and burn SKU numbers on
 * every pause in typing. Autosave protects the operator's work; "Save draft"
 * remains the deliberate act that puts the product in Shopify.
 */
export async function autosaveDraftAction(
  request: SaveDraftRequest,
): Promise<ActionResult<{ bundle: DraftBundle }>> {
  return withOperator(async (operator) => {
    const draftId = request.draftId
    // Never creates a draft: a selection only becomes a product on Save draft or Publish.
    if (draftId === null) throw new ConsoleError('Autosave needs a draft. Press Save draft.', null, false)
    await saveDraft(operator, { ...request, draftId })
    return { bundle: await bundle(draftId, request.allowZeroStock) }
  })
}

export interface PublishSummary {
  readonly sku: string
  readonly title: string
  readonly handle: string
  readonly shopifyProductId: string
  readonly shopifyStatus: string | null
  readonly reusedIdentity: boolean
  readonly imageCount: number
  readonly altTexts: readonly { readonly mediaId: string; readonly alt: string | null }[]
  /**
   * The sales channels the product went live on. Shown because the operator's
   * previous job was to open Shopify and tick these by hand; seeing them named
   * in the console is what tells them the trip is no longer needed.
   */
  readonly salesChannels: readonly string[]
}

export async function publishDraftAction(
  request: SaveDraftRequest,
): Promise<ActionResult<{ summary: PublishSummary; bundle: DraftBundle; queue: QueueSnapshot }>> {
  return withOperator((operator) => withRequestedDraft(operator, request, async (input) => {
    const draftId = input.draftId
    // Save first, in the same click. Publishing what is on screen while the
    // database holds something older is the one way a "what you see is what you
    // published" preview can lie.
    await saveDraft(operator, input)

    const published = await publishDraftForOperator(draftId, operator, {
      allowZeroStock: request.allowZeroStock,
    })
    // D177: design labels after the response, never part of the publish. Not returned to after(): Next waits for what
    // after() is handed before a restart lets the process go, and a deploy must not wait on Claude.
    after(() => { void labelDraftDesign(draftId) })

    return {
      summary: {
        sku: published.result.sku,
        title: published.result.title,
        handle: published.result.handle,
        shopifyProductId: published.result.shopifyProductId,
        shopifyStatus: published.shopifyStatus,
        reusedIdentity: published.result.reusedIdentity,
        imageCount: published.media.length,
        altTexts: published.media.map((m) => ({ mediaId: m.id, alt: m.alt })),
        salesChannels: published.result.salesChannels.map((channel) => channel.name),
      },
      bundle: await bundle(draftId, request.allowZeroStock),
      queue: await loadQueue(),
    }
  }))
}

export async function loadDraftLabelPrintAction(
  draftId: string,
): Promise<ActionResult<{ offer: Awaited<ReturnType<typeof loadDraftLabelOffer>> }>> {
  return withOperator(async () => ({ offer: await loadDraftLabelOffer(draftId) }))
}

export async function confirmDraftLabelsPrintedAction(draftId: string): Promise<ActionResult<{ ok: true }>> {
  return withOperator(async (operator) => {
    await markDraftLabelsPrinted(draftId, operator)
    return { ok: true as const }
  })
}
