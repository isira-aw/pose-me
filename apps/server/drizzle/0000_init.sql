CREATE TYPE "public"."account_entry_type" AS ENUM('CHARGE', 'PAYMENT', 'REFUND', 'ADJUST');--> statement-breakpoint
CREATE TYPE "public"."cash_movement_type" AS ENUM('PAY_IN', 'PAY_OUT', 'DROP');--> statement-breakpoint
CREATE TYPE "public"."doc_status" AS ENUM('DRAFT', 'ORDERED', 'PARTIAL', 'RECEIVED', 'CANCELLED');--> statement-breakpoint
CREATE TYPE "public"."loyalty_type" AS ENUM('EARN', 'REDEEM', 'ADJUST', 'REVERSE');--> statement-breakpoint
CREATE TYPE "public"."movement_type" AS ENUM('OPENING', 'SALE', 'SALE_RETURN', 'GRN', 'PURCHASE_RETURN', 'ADJUSTMENT', 'TRANSFER_OUT', 'TRANSFER_IN', 'VOID');--> statement-breakpoint
CREATE TYPE "public"."payment_method" AS ENUM('CASH', 'CARD', 'QR', 'CREDIT', 'LOYALTY', 'VOUCHER', 'BANK');--> statement-breakpoint
CREATE TYPE "public"."promotion_type" AS ENUM('PERCENT', 'AMOUNT', 'FIXED_PRICE', 'BUY_X_GET_Y', 'MULTI_BUY');--> statement-breakpoint
CREATE TYPE "public"."role" AS ENUM('OWNER', 'BRANCH_MANAGER', 'CASHIER', 'INVENTORY_MANAGER', 'ACCOUNTANT', 'DEVELOPER');--> statement-breakpoint
CREATE TYPE "public"."sale_status" AS ENUM('COMPLETED', 'VOIDED');--> statement-breakpoint
CREATE TYPE "public"."shift_status" AS ENUM('OPEN', 'CLOSED');--> statement-breakpoint
CREATE TYPE "public"."transfer_status" AS ENUM('DRAFT', 'SENT', 'RECEIVED', 'CANCELLED');--> statement-breakpoint
CREATE TABLE "attendance" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"branch_id" uuid NOT NULL,
	"clock_in" timestamp with time zone NOT NULL,
	"clock_out" timestamp with time zone,
	"note" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"row_version" bigint DEFAULT 0 NOT NULL,
	"version_at" timestamp with time zone DEFAULT now() NOT NULL,
	"sync_origin" uuid
);
--> statement-breakpoint
CREATE TABLE "audit_log" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"branch_id" uuid,
	"user_id" uuid,
	"action" text NOT NULL,
	"entity" text,
	"entity_id" text,
	"data" jsonb,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"row_version" bigint DEFAULT 0 NOT NULL,
	"version_at" timestamp with time zone DEFAULT now() NOT NULL,
	"sync_origin" uuid
);
--> statement-breakpoint
CREATE TABLE "branch" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"code" text NOT NULL,
	"name" text NOT NULL,
	"address" text,
	"phone" text,
	"is_active" boolean DEFAULT true NOT NULL,
	"sync_enabled" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"row_version" bigint DEFAULT 0 NOT NULL,
	"version_at" timestamp with time zone DEFAULT now() NOT NULL,
	"sync_origin" uuid,
	CONSTRAINT "branch_code_unique" UNIQUE("code")
);
--> statement-breakpoint
CREATE TABLE "branch_price" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"product_id" uuid NOT NULL,
	"branch_id" uuid NOT NULL,
	"sell_price" numeric(14, 2) NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"row_version" bigint DEFAULT 0 NOT NULL,
	"version_at" timestamp with time zone DEFAULT now() NOT NULL,
	"sync_origin" uuid
);
--> statement-breakpoint
CREATE TABLE "cash_movement" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"shift_id" uuid NOT NULL,
	"branch_id" uuid NOT NULL,
	"type" "cash_movement_type" NOT NULL,
	"amount" numeric(14, 2) NOT NULL,
	"reason" text NOT NULL,
	"user_id" uuid NOT NULL,
	"approved_by_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"row_version" bigint DEFAULT 0 NOT NULL,
	"version_at" timestamp with time zone DEFAULT now() NOT NULL,
	"sync_origin" uuid
);
--> statement-breakpoint
CREATE TABLE "category" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"name" text NOT NULL,
	"parent_id" uuid,
	"sort_order" integer DEFAULT 0 NOT NULL,
	"show_on_pos" boolean DEFAULT false NOT NULL,
	"color" text,
	"is_active" boolean DEFAULT true NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"row_version" bigint DEFAULT 0 NOT NULL,
	"version_at" timestamp with time zone DEFAULT now() NOT NULL,
	"sync_origin" uuid
);
--> statement-breakpoint
CREATE TABLE "customer" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"code" text NOT NULL,
	"name" text NOT NULL,
	"phone" text,
	"email" text,
	"address" text,
	"nic" text,
	"birthday" timestamp with time zone,
	"points" integer DEFAULT 0 NOT NULL,
	"balance" numeric(14, 2) DEFAULT 0 NOT NULL,
	"lifetime_spend" numeric(14, 2) DEFAULT 0 NOT NULL,
	"tier" text,
	"credit_limit" numeric(14, 2) DEFAULT 0 NOT NULL,
	"is_active" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"row_version" bigint DEFAULT 0 NOT NULL,
	"version_at" timestamp with time zone DEFAULT now() NOT NULL,
	"sync_origin" uuid,
	CONSTRAINT "customer_code_unique" UNIQUE("code")
);
--> statement-breakpoint
CREATE TABLE "customer_account_entry" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"customer_id" uuid NOT NULL,
	"branch_id" uuid,
	"type" "account_entry_type" NOT NULL,
	"amount" numeric(14, 2) NOT NULL,
	"method" "payment_method",
	"sale_id" text,
	"shift_id" uuid,
	"reference" text,
	"note" text,
	"user_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"row_version" bigint DEFAULT 0 NOT NULL,
	"version_at" timestamp with time zone DEFAULT now() NOT NULL,
	"sync_origin" uuid
);
--> statement-breakpoint
CREATE TABLE "document_sequence" (
	"key" text PRIMARY KEY NOT NULL,
	"next" integer DEFAULT 1 NOT NULL
);
--> statement-breakpoint
CREATE TABLE "expense" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"number" text NOT NULL,
	"branch_id" uuid NOT NULL,
	"category_id" uuid,
	"amount" numeric(14, 2) NOT NULL,
	"method" "payment_method" DEFAULT 'CASH' NOT NULL,
	"shift_id" uuid,
	"payee" text,
	"reference" text,
	"note" text,
	"expense_date" timestamp with time zone DEFAULT now() NOT NULL,
	"user_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"row_version" bigint DEFAULT 0 NOT NULL,
	"version_at" timestamp with time zone DEFAULT now() NOT NULL,
	"sync_origin" uuid,
	CONSTRAINT "expense_number_unique" UNIQUE("number")
);
--> statement-breakpoint
CREATE TABLE "expense_category" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"name" text NOT NULL,
	"is_active" boolean DEFAULT true NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"row_version" bigint DEFAULT 0 NOT NULL,
	"version_at" timestamp with time zone DEFAULT now() NOT NULL,
	"sync_origin" uuid,
	CONSTRAINT "expense_category_name_unique" UNIQUE("name")
);
--> statement-breakpoint
CREATE TABLE "goods_receipt" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"number" text NOT NULL,
	"supplier_id" uuid NOT NULL,
	"branch_id" uuid NOT NULL,
	"order_id" uuid,
	"invoice_no" text,
	"invoice_date" timestamp with time zone,
	"subtotal" numeric(14, 2) DEFAULT 0 NOT NULL,
	"discount" numeric(14, 2) DEFAULT 0 NOT NULL,
	"tax" numeric(14, 2) DEFAULT 0 NOT NULL,
	"total" numeric(14, 2) DEFAULT 0 NOT NULL,
	"note" text,
	"created_by_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"row_version" bigint DEFAULT 0 NOT NULL,
	"version_at" timestamp with time zone DEFAULT now() NOT NULL,
	"sync_origin" uuid,
	CONSTRAINT "goods_receipt_number_unique" UNIQUE("number")
);
--> statement-breakpoint
CREATE TABLE "goods_receipt_line" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"receipt_id" uuid NOT NULL,
	"product_id" uuid NOT NULL,
	"qty" numeric(14, 3) NOT NULL,
	"free_qty" numeric(14, 3) DEFAULT 0 NOT NULL,
	"unit_cost" numeric(14, 4) NOT NULL,
	"sell_price" numeric(14, 2),
	"batch_no" text,
	"expiry_date" timestamp with time zone,
	"line_total" numeric(14, 2) NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"row_version" bigint DEFAULT 0 NOT NULL,
	"version_at" timestamp with time zone DEFAULT now() NOT NULL,
	"sync_origin" uuid
);
--> statement-breakpoint
CREATE TABLE "held_sale" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"branch_id" uuid NOT NULL,
	"terminal_id" uuid,
	"cashier_id" uuid NOT NULL,
	"label" text,
	"cart" jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "loyalty_transaction" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"customer_id" uuid NOT NULL,
	"branch_id" uuid,
	"type" "loyalty_type" NOT NULL,
	"points" integer NOT NULL,
	"sale_id" text,
	"note" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"row_version" bigint DEFAULT 0 NOT NULL,
	"version_at" timestamp with time zone DEFAULT now() NOT NULL,
	"sync_origin" uuid
);
--> statement-breakpoint
CREATE TABLE "product" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"sku" text NOT NULL,
	"name" text NOT NULL,
	"name_local" text,
	"category_id" uuid,
	"brand" text,
	"unit" text DEFAULT 'pcs' NOT NULL,
	"is_weighed" boolean DEFAULT false NOT NULL,
	"plu_code" text,
	"cost_price" numeric(14, 2) DEFAULT 0 NOT NULL,
	"sell_price" numeric(14, 2) NOT NULL,
	"mrp" numeric(14, 2),
	"tax_rate_id" uuid,
	"track_stock" boolean DEFAULT true NOT NULL,
	"reorder_level" numeric(14, 3) DEFAULT 0 NOT NULL,
	"reorder_qty" numeric(14, 3) DEFAULT 0 NOT NULL,
	"open_price" boolean DEFAULT false NOT NULL,
	"allow_discount" boolean DEFAULT true NOT NULL,
	"show_on_pos" boolean DEFAULT false NOT NULL,
	"supplier_id" uuid,
	"is_active" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"row_version" bigint DEFAULT 0 NOT NULL,
	"version_at" timestamp with time zone DEFAULT now() NOT NULL,
	"sync_origin" uuid,
	CONSTRAINT "product_sku_unique" UNIQUE("sku"),
	CONSTRAINT "product_pluCode_unique" UNIQUE("plu_code")
);
--> statement-breakpoint
CREATE TABLE "product_barcode" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"product_id" uuid NOT NULL,
	"barcode" text NOT NULL,
	"pack_qty" numeric(14, 3) DEFAULT 1 NOT NULL,
	"pack_price" numeric(14, 2),
	"deleted_at" timestamp with time zone,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"row_version" bigint DEFAULT 0 NOT NULL,
	"version_at" timestamp with time zone DEFAULT now() NOT NULL,
	"sync_origin" uuid,
	CONSTRAINT "product_barcode_barcode_unique" UNIQUE("barcode")
);
--> statement-breakpoint
CREATE TABLE "promotion" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"name" text NOT NULL,
	"type" "promotion_type" NOT NULL,
	"value" numeric(14, 2) NOT NULL,
	"buy_qty" integer,
	"get_qty" integer,
	"min_qty" numeric(14, 3),
	"applies_to_all" boolean DEFAULT false NOT NULL,
	"product_ids" uuid[] DEFAULT '{}' NOT NULL,
	"category_ids" uuid[] DEFAULT '{}' NOT NULL,
	"branch_ids" uuid[] DEFAULT '{}' NOT NULL,
	"start_at" timestamp with time zone,
	"end_at" timestamp with time zone,
	"is_active" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"row_version" bigint DEFAULT 0 NOT NULL,
	"version_at" timestamp with time zone DEFAULT now() NOT NULL,
	"sync_origin" uuid
);
--> statement-breakpoint
CREATE TABLE "purchase_order" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"number" text NOT NULL,
	"supplier_id" uuid NOT NULL,
	"branch_id" uuid NOT NULL,
	"status" "doc_status" DEFAULT 'DRAFT' NOT NULL,
	"expected_date" timestamp with time zone,
	"note" text,
	"total" numeric(14, 2) DEFAULT 0 NOT NULL,
	"created_by_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"row_version" bigint DEFAULT 0 NOT NULL,
	"version_at" timestamp with time zone DEFAULT now() NOT NULL,
	"sync_origin" uuid,
	CONSTRAINT "purchase_order_number_unique" UNIQUE("number")
);
--> statement-breakpoint
CREATE TABLE "purchase_order_line" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"order_id" uuid NOT NULL,
	"product_id" uuid NOT NULL,
	"qty" numeric(14, 3) NOT NULL,
	"received_qty" numeric(14, 3) DEFAULT 0 NOT NULL,
	"unit_cost" numeric(14, 4) NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"row_version" bigint DEFAULT 0 NOT NULL,
	"version_at" timestamp with time zone DEFAULT now() NOT NULL,
	"sync_origin" uuid
);
--> statement-breakpoint
CREATE TABLE "purchase_return" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"number" text NOT NULL,
	"supplier_id" uuid NOT NULL,
	"branch_id" uuid NOT NULL,
	"receipt_id" uuid,
	"reason" text NOT NULL,
	"total" numeric(14, 2) DEFAULT 0 NOT NULL,
	"created_by_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"row_version" bigint DEFAULT 0 NOT NULL,
	"version_at" timestamp with time zone DEFAULT now() NOT NULL,
	"sync_origin" uuid,
	CONSTRAINT "purchase_return_number_unique" UNIQUE("number")
);
--> statement-breakpoint
CREATE TABLE "purchase_return_line" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"return_id" uuid NOT NULL,
	"product_id" uuid NOT NULL,
	"qty" numeric(14, 3) NOT NULL,
	"unit_cost" numeric(14, 4) NOT NULL,
	"line_total" numeric(14, 2) NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"row_version" bigint DEFAULT 0 NOT NULL,
	"version_at" timestamp with time zone DEFAULT now() NOT NULL,
	"sync_origin" uuid
);
--> statement-breakpoint
CREATE TABLE "sale" (
	"id" uuid PRIMARY KEY NOT NULL,
	"number" text NOT NULL,
	"branch_id" uuid NOT NULL,
	"terminal_id" uuid,
	"shift_id" uuid,
	"cashier_id" uuid NOT NULL,
	"customer_id" uuid,
	"status" "sale_status" DEFAULT 'COMPLETED' NOT NULL,
	"subtotal" numeric(14, 2) NOT NULL,
	"discount_total" numeric(14, 2) DEFAULT 0 NOT NULL,
	"tax_total" numeric(14, 2) DEFAULT 0 NOT NULL,
	"rounding" numeric(14, 2) DEFAULT 0 NOT NULL,
	"total" numeric(14, 2) NOT NULL,
	"paid_total" numeric(14, 2) NOT NULL,
	"change_due" numeric(14, 2) DEFAULT 0 NOT NULL,
	"cost_total" numeric(14, 2) DEFAULT 0 NOT NULL,
	"points_earned" integer DEFAULT 0 NOT NULL,
	"points_redeemed" integer DEFAULT 0 NOT NULL,
	"note" text,
	"approved_by_id" uuid,
	"voided_by_id" uuid,
	"voided_at" timestamp with time zone,
	"void_reason" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"row_version" bigint DEFAULT 0 NOT NULL,
	"version_at" timestamp with time zone DEFAULT now() NOT NULL,
	"sync_origin" uuid,
	CONSTRAINT "sale_number_unique" UNIQUE("number")
);
--> statement-breakpoint
CREATE TABLE "sale_line" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"sale_id" uuid NOT NULL,
	"line_no" integer NOT NULL,
	"product_id" uuid NOT NULL,
	"barcode" text,
	"name" text NOT NULL,
	"qty" numeric(14, 3) NOT NULL,
	"unit_price" numeric(14, 2) NOT NULL,
	"original_price" numeric(14, 2) NOT NULL,
	"promo_discount" numeric(14, 2) DEFAULT 0 NOT NULL,
	"manual_discount" numeric(14, 2) DEFAULT 0 NOT NULL,
	"discount" numeric(14, 2) DEFAULT 0 NOT NULL,
	"tax_rate" numeric(6, 3) DEFAULT 0 NOT NULL,
	"tax_amount" numeric(14, 2) DEFAULT 0 NOT NULL,
	"line_total" numeric(14, 2) NOT NULL,
	"unit_cost" numeric(14, 4) DEFAULT 0 NOT NULL,
	"promotion_id" uuid,
	"returned_qty" numeric(14, 3) DEFAULT 0 NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"row_version" bigint DEFAULT 0 NOT NULL,
	"version_at" timestamp with time zone DEFAULT now() NOT NULL,
	"sync_origin" uuid
);
--> statement-breakpoint
CREATE TABLE "sale_payment" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"sale_id" uuid NOT NULL,
	"method" "payment_method" NOT NULL,
	"amount" numeric(14, 2) NOT NULL,
	"reference" text,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"row_version" bigint DEFAULT 0 NOT NULL,
	"version_at" timestamp with time zone DEFAULT now() NOT NULL,
	"sync_origin" uuid
);
--> statement-breakpoint
CREATE TABLE "sale_return" (
	"id" uuid PRIMARY KEY NOT NULL,
	"number" text NOT NULL,
	"original_sale_id" uuid NOT NULL,
	"branch_id" uuid NOT NULL,
	"terminal_id" uuid,
	"shift_id" uuid,
	"cashier_id" uuid NOT NULL,
	"approved_by_id" uuid,
	"customer_id" uuid,
	"refund_method" "payment_method" NOT NULL,
	"reason" text NOT NULL,
	"total" numeric(14, 2) NOT NULL,
	"tax_total" numeric(14, 2) DEFAULT 0 NOT NULL,
	"points_reversed" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"row_version" bigint DEFAULT 0 NOT NULL,
	"version_at" timestamp with time zone DEFAULT now() NOT NULL,
	"sync_origin" uuid,
	CONSTRAINT "sale_return_number_unique" UNIQUE("number")
);
--> statement-breakpoint
CREATE TABLE "sale_return_line" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"return_id" uuid NOT NULL,
	"sale_line_id" uuid NOT NULL,
	"product_id" uuid NOT NULL,
	"name" text NOT NULL,
	"qty" numeric(14, 3) NOT NULL,
	"amount" numeric(14, 2) NOT NULL,
	"tax_amount" numeric(14, 2) DEFAULT 0 NOT NULL,
	"restock" boolean DEFAULT true NOT NULL,
	"unit_cost" numeric(14, 4) DEFAULT 0 NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"row_version" bigint DEFAULT 0 NOT NULL,
	"version_at" timestamp with time zone DEFAULT now() NOT NULL,
	"sync_origin" uuid
);
--> statement-breakpoint
CREATE TABLE "setting" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"key" text NOT NULL,
	"value" jsonb NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"row_version" bigint DEFAULT 0 NOT NULL,
	"version_at" timestamp with time zone DEFAULT now() NOT NULL,
	"sync_origin" uuid,
	CONSTRAINT "setting_key_unique" UNIQUE("key")
);
--> statement-breakpoint
CREATE TABLE "shift" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"number" text NOT NULL,
	"branch_id" uuid NOT NULL,
	"terminal_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"status" "shift_status" DEFAULT 'OPEN' NOT NULL,
	"opened_at" timestamp with time zone DEFAULT now() NOT NULL,
	"closed_at" timestamp with time zone,
	"opening_float" numeric(14, 2) NOT NULL,
	"expected_cash" numeric(14, 2),
	"counted_cash" numeric(14, 2),
	"variance" numeric(14, 2),
	"denominations" jsonb,
	"summary" jsonb,
	"close_note" text,
	"closed_by_id" uuid,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"row_version" bigint DEFAULT 0 NOT NULL,
	"version_at" timestamp with time zone DEFAULT now() NOT NULL,
	"sync_origin" uuid,
	CONSTRAINT "shift_number_unique" UNIQUE("number")
);
--> statement-breakpoint
CREATE TABLE "stock_adjustment" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"number" text NOT NULL,
	"branch_id" uuid NOT NULL,
	"reason" text NOT NULL,
	"note" text,
	"is_count" boolean DEFAULT false NOT NULL,
	"user_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"row_version" bigint DEFAULT 0 NOT NULL,
	"version_at" timestamp with time zone DEFAULT now() NOT NULL,
	"sync_origin" uuid,
	CONSTRAINT "stock_adjustment_number_unique" UNIQUE("number")
);
--> statement-breakpoint
CREATE TABLE "stock_adjustment_line" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"adjustment_id" uuid NOT NULL,
	"product_id" uuid NOT NULL,
	"qty_change" numeric(14, 3) NOT NULL,
	"counted_qty" numeric(14, 3),
	"system_qty" numeric(14, 3),
	"unit_cost" numeric(14, 4) DEFAULT 0 NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"row_version" bigint DEFAULT 0 NOT NULL,
	"version_at" timestamp with time zone DEFAULT now() NOT NULL,
	"sync_origin" uuid
);
--> statement-breakpoint
CREATE TABLE "stock_level" (
	"branch_id" uuid NOT NULL,
	"product_id" uuid NOT NULL,
	"qty" numeric(14, 3) DEFAULT 0 NOT NULL,
	"avg_cost" numeric(14, 4) DEFAULT 0 NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "stock_level_branch_id_product_id_pk" PRIMARY KEY("branch_id","product_id")
);
--> statement-breakpoint
CREATE TABLE "stock_movement" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"branch_id" uuid NOT NULL,
	"product_id" uuid NOT NULL,
	"type" "movement_type" NOT NULL,
	"qty" numeric(14, 3) NOT NULL,
	"unit_cost" numeric(14, 4) DEFAULT 0 NOT NULL,
	"ref_type" text,
	"ref_id" text,
	"note" text,
	"user_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"row_version" bigint DEFAULT 0 NOT NULL,
	"version_at" timestamp with time zone DEFAULT now() NOT NULL,
	"sync_origin" uuid
);
--> statement-breakpoint
CREATE TABLE "stock_transfer" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"number" text NOT NULL,
	"from_branch_id" uuid NOT NULL,
	"to_branch_id" uuid NOT NULL,
	"status" "transfer_status" DEFAULT 'DRAFT' NOT NULL,
	"note" text,
	"created_by_id" uuid,
	"sent_at" timestamp with time zone,
	"received_at" timestamp with time zone,
	"received_by_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"row_version" bigint DEFAULT 0 NOT NULL,
	"version_at" timestamp with time zone DEFAULT now() NOT NULL,
	"sync_origin" uuid,
	CONSTRAINT "stock_transfer_number_unique" UNIQUE("number")
);
--> statement-breakpoint
CREATE TABLE "stock_transfer_line" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"transfer_id" uuid NOT NULL,
	"product_id" uuid NOT NULL,
	"qty" numeric(14, 3) NOT NULL,
	"received_qty" numeric(14, 3),
	"unit_cost" numeric(14, 4) DEFAULT 0 NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"row_version" bigint DEFAULT 0 NOT NULL,
	"version_at" timestamp with time zone DEFAULT now() NOT NULL,
	"sync_origin" uuid
);
--> statement-breakpoint
CREATE TABLE "supplier" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"code" text NOT NULL,
	"name" text NOT NULL,
	"contact_name" text,
	"phone" text,
	"email" text,
	"address" text,
	"tax_id" text,
	"payment_terms" integer DEFAULT 30 NOT NULL,
	"is_active" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"row_version" bigint DEFAULT 0 NOT NULL,
	"version_at" timestamp with time zone DEFAULT now() NOT NULL,
	"sync_origin" uuid,
	CONSTRAINT "supplier_code_unique" UNIQUE("code")
);
--> statement-breakpoint
CREATE TABLE "supplier_payment" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"supplier_id" uuid NOT NULL,
	"branch_id" uuid,
	"amount" numeric(14, 2) NOT NULL,
	"method" "payment_method" NOT NULL,
	"reference" text,
	"note" text,
	"paid_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"row_version" bigint DEFAULT 0 NOT NULL,
	"version_at" timestamp with time zone DEFAULT now() NOT NULL,
	"sync_origin" uuid
);
--> statement-breakpoint
CREATE TABLE "sync_node" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"branch_id" uuid NOT NULL,
	"key_hash" text NOT NULL,
	"last_seen_at" timestamp with time zone,
	"last_ip" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "sync_node_branchId_unique" UNIQUE("branch_id")
);
--> statement-breakpoint
CREATE TABLE "sync_state" (
	"id" text PRIMARY KEY NOT NULL,
	"pull_cursors" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"push_cursors" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"last_pull_at" timestamp with time zone,
	"last_push_at" timestamp with time zone,
	"last_error" text,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "tax_rate" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"name" text NOT NULL,
	"rate" numeric(6, 3) NOT NULL,
	"is_default" boolean DEFAULT false NOT NULL,
	"is_active" boolean DEFAULT true NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"row_version" bigint DEFAULT 0 NOT NULL,
	"version_at" timestamp with time zone DEFAULT now() NOT NULL,
	"sync_origin" uuid
);
--> statement-breakpoint
CREATE TABLE "terminal" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"branch_id" uuid NOT NULL,
	"code" text NOT NULL,
	"name" text NOT NULL,
	"hardware" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"is_active" boolean DEFAULT true NOT NULL,
	"last_seen_at" timestamp with time zone,
	"app_version" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"row_version" bigint DEFAULT 0 NOT NULL,
	"version_at" timestamp with time zone DEFAULT now() NOT NULL,
	"sync_origin" uuid
);
--> statement-breakpoint
CREATE TABLE "app_user" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"username" text NOT NULL,
	"full_name" text NOT NULL,
	"password_hash" text NOT NULL,
	"pin_hash" text,
	"role" "role" NOT NULL,
	"branch_id" uuid,
	"phone" text,
	"email" text,
	"employee_code" text,
	"extra_permissions" text[] DEFAULT '{}' NOT NULL,
	"denied_permissions" text[] DEFAULT '{}' NOT NULL,
	"is_active" boolean DEFAULT true NOT NULL,
	"last_login_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"row_version" bigint DEFAULT 0 NOT NULL,
	"version_at" timestamp with time zone DEFAULT now() NOT NULL,
	"sync_origin" uuid,
	CONSTRAINT "app_user_username_unique" UNIQUE("username")
);
--> statement-breakpoint
CREATE INDEX "attendance_user_id_clock_in_index" ON "attendance" USING btree ("user_id","clock_in");--> statement-breakpoint
CREATE INDEX "audit_log_entity_entity_id_index" ON "audit_log" USING btree ("entity","entity_id");--> statement-breakpoint
CREATE INDEX "audit_log_created_at_index" ON "audit_log" USING btree ("created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "branch_price_product_id_branch_id_index" ON "branch_price" USING btree ("product_id","branch_id");--> statement-breakpoint
CREATE INDEX "cash_movement_shift_id_index" ON "cash_movement" USING btree ("shift_id");--> statement-breakpoint
CREATE INDEX "customer_name_index" ON "customer" USING btree ("name");--> statement-breakpoint
CREATE INDEX "customer_phone_index" ON "customer" USING btree ("phone");--> statement-breakpoint
CREATE INDEX "customer_account_entry_customer_id_index" ON "customer_account_entry" USING btree ("customer_id");--> statement-breakpoint
CREATE INDEX "expense_branch_id_expense_date_index" ON "expense" USING btree ("branch_id","expense_date");--> statement-breakpoint
CREATE INDEX "goods_receipt_supplier_id_index" ON "goods_receipt" USING btree ("supplier_id");--> statement-breakpoint
CREATE INDEX "goods_receipt_line_receipt_id_index" ON "goods_receipt_line" USING btree ("receipt_id");--> statement-breakpoint
CREATE INDEX "loyalty_transaction_customer_id_index" ON "loyalty_transaction" USING btree ("customer_id");--> statement-breakpoint
CREATE INDEX "product_name_index" ON "product" USING btree ("name");--> statement-breakpoint
CREATE INDEX "product_category_id_index" ON "product" USING btree ("category_id");--> statement-breakpoint
CREATE INDEX "product_barcode_product_id_index" ON "product_barcode" USING btree ("product_id");--> statement-breakpoint
CREATE INDEX "purchase_order_line_order_id_index" ON "purchase_order_line" USING btree ("order_id");--> statement-breakpoint
CREATE INDEX "purchase_return_line_return_id_index" ON "purchase_return_line" USING btree ("return_id");--> statement-breakpoint
CREATE INDEX "sale_branch_id_created_at_index" ON "sale" USING btree ("branch_id","created_at");--> statement-breakpoint
CREATE INDEX "sale_shift_id_index" ON "sale" USING btree ("shift_id");--> statement-breakpoint
CREATE INDEX "sale_customer_id_index" ON "sale" USING btree ("customer_id");--> statement-breakpoint
CREATE INDEX "sale_line_sale_id_index" ON "sale_line" USING btree ("sale_id");--> statement-breakpoint
CREATE INDEX "sale_line_product_id_index" ON "sale_line" USING btree ("product_id");--> statement-breakpoint
CREATE INDEX "sale_payment_sale_id_index" ON "sale_payment" USING btree ("sale_id");--> statement-breakpoint
CREATE INDEX "sale_return_original_sale_id_index" ON "sale_return" USING btree ("original_sale_id");--> statement-breakpoint
CREATE INDEX "sale_return_shift_id_index" ON "sale_return" USING btree ("shift_id");--> statement-breakpoint
CREATE INDEX "sale_return_line_return_id_index" ON "sale_return_line" USING btree ("return_id");--> statement-breakpoint
CREATE INDEX "shift_terminal_id_status_index" ON "shift" USING btree ("terminal_id","status");--> statement-breakpoint
CREATE INDEX "stock_adjustment_line_adjustment_id_index" ON "stock_adjustment_line" USING btree ("adjustment_id");--> statement-breakpoint
CREATE INDEX "stock_movement_branch_id_product_id_created_at_index" ON "stock_movement" USING btree ("branch_id","product_id","created_at");--> statement-breakpoint
CREATE INDEX "stock_movement_ref_type_ref_id_index" ON "stock_movement" USING btree ("ref_type","ref_id");--> statement-breakpoint
CREATE INDEX "stock_transfer_line_transfer_id_index" ON "stock_transfer_line" USING btree ("transfer_id");--> statement-breakpoint
CREATE INDEX "supplier_payment_supplier_id_index" ON "supplier_payment" USING btree ("supplier_id");--> statement-breakpoint
CREATE UNIQUE INDEX "terminal_branch_id_code_index" ON "terminal" USING btree ("branch_id","code");