-- AlterTable
ALTER TABLE "bookings" ADD COLUMN     "confirmed_payment_id" UUID;

-- CreateIndex
CREATE UNIQUE INDEX "bookings_confirmed_payment_id_key" ON "bookings"("confirmed_payment_id");

-- AddForeignKey
ALTER TABLE "bookings" ADD CONSTRAINT "bookings_confirmed_payment_id_fkey" FOREIGN KEY ("confirmed_payment_id") REFERENCES "payments"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

