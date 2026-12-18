import { Schema } from 'mongoose';

/**
 * Starting equipment (StartingEquipment in @mod20/types), shared by
 * everything that grants it. Options keep their _id, sent as `id`. Checked by
 * parseStartingEquipment.
 */
export const startingEquipmentSchema = new Schema(
  {
    options: {
      type: [
        new Schema(
          {
            label: { type: String, required: true, trim: true },
            items: {
              type: [
                new Schema(
                  {
                    item: { type: Schema.Types.ObjectId, ref: 'Equipment', required: true },
                    quantity: { type: Number, required: true }
                  },
                  { _id: false }
                )
              ],
              default: []
            },
            money: new Schema(
              {
                amount: { type: Number, required: true },
                currency: { type: Schema.Types.ObjectId, required: true }
              },
              { _id: false }
            )
          },
          { toJSON: { virtuals: true }, toObject: { virtuals: true } }
        )
      ],
      default: []
    },
    note: { type: String, trim: true }
  },
  { _id: false }
);

// Path of the items in a document field holding starting equipment, for
// population and references
export const startingEquipmentItemPath = (field: string) => `${field}.options.items.item`;
