/**
 * Everything the browser is allowed to know.
 *
 * These are the ONLY shapes that cross from the server into the console. There
 * is no storage key, no bucket name, no draft-internal id the operator cannot
 * already see, and no public URL — an image is Loupe's own route for a version,
 * which needs the operator's session (D165), or, where Shopify or the Restock
 * screens still need one, a presigned URL with an expiry stamped on it.
 */

export interface SignedImage {
  /** `/api/images/<version>?size=…` (D165), or a short-lived presigned R2 GET. Never public. */
  readonly url: string
  /** Epoch milliseconds. Far in the future for a stable Loupe URL; Tracking refreshes presigned ones before it passes. */
  readonly expiresAt: number
}

export interface VersionSummary {
  readonly id: string
  readonly kind: 'original' | 'generated'
  readonly versionNo: number
  /** The version the enhancement pipeline marked as the one to publish. */
  readonly isSelected: boolean
  readonly model: string | null
  readonly width: number | null
  readonly height: number | null
  readonly createdAt: string
  readonly thumb: SignedImage | null
  readonly full: SignedImage | null
}

/** D142: Claude's verdict on an image it delivered. */
export type AgentTag = 'needs_review' | 'ready' | 'restock'

/** D142: what Claude suggests for a restock listing, from the old product and its live stock. Applied only by an operator click. */
export interface AgentSuggest {
  readonly pricePaise: number | null
  /** One of the three fixed materials, or null when the old listing had something else. */
  readonly material: '304' | '316L' | 'Brass' | null
  readonly titleSuffix: string | null
  readonly variantKind: VariantKind | null
  readonly colours: readonly string[]
  readonly oldHandle: string | null
  readonly oldStatus: string | null
  readonly available: number | null
  readonly committed: number | null
  readonly onHand: number | null
  /** True when the old listing is sold out and should be archived once this one is live. */
  readonly archiveOld: boolean
  /** D148: other sold-out SKUs of the same design; publish archives them after the one this draft supersedes. */
  readonly alsoArchive: readonly string[]
}

/** D241: the size of a piece, read from the ruler in its phone photograph. */
export interface PhotoSize {
  /** What a customer would read. Empty: no size (never measured, or a person took it away). */
  readonly text: string
  /** The measured size in words; null when the ruler could not be read. */
  readonly measured: string | null
  readonly edited: boolean
  /** Why it could not be read. */
  readonly problem: string | null
  /** Version of the picture with the lines on it, for its address; null without one. */
  readonly picture: string | null
}

/** D142: the agent's annotations on an intake row; all null for a Drive or operator upload. */
export interface AgentMarks {
  readonly agentTag: AgentTag | null
  readonly agentNote: string | null
  readonly restockSku: string | null
  readonly agentSuggest: AgentSuggest | null
  /** D145: set while a redo job for this image is queued or running; the note is what the operator asked for. */
  readonly reenhanceJobId: string | null
  readonly reenhanceNote: string | null
  /** D148: the phone photograph this image was rendered from, when Loupe holds it; `orig` shows it (D175: by this id, no round trip). */
  readonly phonePhotoId: string | null
}

export interface PhotoSummary extends AgentMarks {
  readonly intakeFileId: string
  readonly filename: string
  /** Manual images are already catalogue-ready and deliberately bypass AI. */
  readonly source: 'drive' | 'manual'
  readonly status: string
  readonly discoveredAt: string
  /** Cached factual description. Becomes the Shopify image alt text. */
  readonly description: string | null
  readonly descriptionMissing: boolean
  readonly presentationClass: string | null
  /** Warning only. Publishing remains available until an operator decides. */
  readonly possibleDuplicate: {
    readonly matchIntakeFileId: string
    readonly matchFilename: string
    readonly distance: number
  } | null
  readonly versions: readonly VersionSummary[]
  /** D241: only for a photograph that had a ruler beside the piece. */
  readonly size?: PhotoSize | null
}

export type QueueTileKind = 'photo' | 'draft'

export interface QueueTile extends AgentMarks {
  readonly kind: QueueTileKind
  /** Intake file id for a photo, draft id for a draft. */
  readonly id: string
  readonly label: string
  readonly thumb: SignedImage | null
  /** Photographs in this product. 1 for an ungrouped photo. */
  readonly imageCount: number
  readonly categoryName: string | null
  readonly status: string
  /** Amber, and only amber. Null means nothing needs a human. */
  readonly attention: string | null
  readonly reservedSku: string | null
  readonly labelsPrinted?: boolean
}

export interface CategoryOption {
  readonly id: string
  readonly name: string
  readonly skuPrefix: string
  readonly titlePattern: string
  /** NULL means unconfirmed — publishing is blocked and the chip says so (D23). */
  readonly shopifyTag: string | null
  readonly defaultWeightG: number | null
  readonly defaultStock: number
  /** `sku_counters.last_number`; the preview shows this + 1. */
  readonly lastNumber: number
  /** D183: active sub-categories in order. Non-empty means every product here must pick one. */
  readonly subcategories: readonly SubcategoryOption[]
  /** D183: the custom material filled in when this category is picked (Jaipur Bags: 250 GSM cotton, quilted). */
  readonly defaultMaterial: string | null
  /** D183: the category's own standard description; null means the jewellery bullets. */
  readonly defaultDescription: string | null
  /** D185: chips shown instead of the jewellery materials (Jaipur Bags: the prints); null = jewellery. */
  readonly materialChoices: readonly string[] | null
  /** D185: the material field's name here ("Print"); null = Material. */
  readonly materialLabel: string | null
}

/** D183: one sub-category chip. */
export interface SubcategoryOption {
  readonly id: string
  readonly name: string
  /** Singular; picking the chip fills the title ending `(<titleLabel>)`. Null: the title is left alone (D237). */
  readonly titleLabel: string | null
  /** Sold in several sizes, which decide the tags (D236). */
  readonly bySizes: boolean
  /** D185: its own standard description; null uses the category's. */
  readonly defaultDescription: string | null
}

export interface MaterialOption {
  readonly id: string
  readonly name: string
}

export interface DraftImageRef {
  readonly imageVersionId: string
  readonly intakeFileId: string
  readonly position: number
  readonly shopifyMediaId: string | null
  /** Colour this photograph represents. Null keeps it as a general product image. */
  readonly colourValue: string | null
}

export type VariantKind = 'none' | 'colour' | 'number' | 'size' | 'colour_size'

export interface DraftVariant {
  /** Only present for a colour + size combination; value is the colour. */
  readonly sizeValue?: string | null
  /** Customer-facing Shopify option value: e.g. Gold or 17. */
  readonly value: string
  /** Inventory for this exact choice at the primary Shopify location. */
  readonly stock: number
  readonly position: number
}

export interface DraftDetail {
  readonly skuScheme?: import('@/lib/publish/variant-sku').SkuScheme
  readonly id: string
  readonly status: 'assembling' | 'publishing' | 'published' | 'failed'
  /** Optimistic-concurrency token. Sent back on save; a mismatch refuses. */
  readonly updatedAt: string
  readonly categoryId: string
  /** D183: required when the category has sub-categories. */
  readonly subcategoryId: string | null
  readonly materialId: string | null
  /** One-off material for this product. Mutually exclusive with materialId. */
  readonly customMaterial: string | null
  /** Plain-text replacement for the standard six-bullet description. */
  readonly descriptionOverride: string | null
  readonly titleSuffix: string | null
  readonly pricePaise: number | null
  readonly weightG: number | null
  readonly variantKind: VariantKind
  /** Empty for a one-stock product; ordered for Colour, Number, or Size options. */
  readonly variants: readonly DraftVariant[]
  /** Simple stock, or a legacy compatibility mirror when variants exist. */
  readonly stock: number
  readonly reservedSku: string | null
  readonly reservedHandle: string | null
  readonly shopifyProductId: string | null
  /** D112/D142: the old product this draft replaces; archived once this one is published. */
  readonly supersedesSku: string | null
  /** False until the operator prints from the post-draft popup. Cancel keeps false. */
  readonly labelsPrinted: boolean
  readonly error: string | null
  readonly publishInFlight: boolean
  readonly photos: readonly PhotoSummary[]
  readonly images: readonly DraftImageRef[]
}

export interface ColourSuggestion {
  readonly name: string
  readonly usageCount: number
}

/**
 * Drive files the pipeline has not yet finished with — no tile exists for these
 * yet, so the grid alone cannot show them. `uploading` is the legacy property
 * name for queued/discovered work, including retry backoff; the UI calls it
 * queued. `processing` is actively leased enhancement work.
 */
export interface QueueSnapshot {
  /** Work still waiting for an operator: ungrouped photographs and open drafts. */
  readonly tiles: readonly QueueTile[]
  /** Published drafts whose published_at falls in today's Asia/Kolkata day. */
  readonly listedTodayTiles: readonly QueueTile[]
  readonly ungroupedCount: number
  readonly draftCount: number
  readonly publishedToday: number
  readonly attentionCount: number
  /** True when the queue hit its cap and is showing only part of the work. */
  readonly truncated: boolean
  /** Epoch ms at which the earliest presigned URL in this snapshot dies. */
  readonly signedUntil: number
  readonly generatedAt: string
}

export interface ConsoleCatalog {
  readonly categories: readonly CategoryOption[]
  readonly materials: readonly MaterialOption[]
}
