package service

import (
	"fmt"
	"math/rand/v2"
)

// A small, curated vocabulary for public aliases. Keep words title-cased
// so the two parts are easy to read without a separator.
var adjectives = [...]string{
	// Colors and materials.
	"Amber", "Apricot", "Aqua", "Auburn", "Azure", "Bronze", "Chestnut", "Cobalt",
	"Copper", "Coral", "Cream", "Crimson", "Emerald", "Flaxen", "Garnet", "Golden",
	"Indigo", "Ivory", "Jade", "Lilac", "Maroon", "Mint", "Ochre", "Olive",
	"Opal", "Pastel", "Pearl", "Rosy", "Ruby", "Russet", "Sable", "Sage",
	"Sepia", "Silver", "Slate", "Tawny", "Teal", "Umber", "Verdant", "Vivid",
	// Light, weather, terrain and seasons.
	"Airy", "Alpine", "Ancient", "Arctic", "Autumn", "Balmy", "Blazing", "Blooming",
	"Breezy", "Bright", "Brisk", "Clear", "Cloudy", "Coastal", "Crisp", "Dappled",
	"Dewy", "Distant", "Dusky", "Early", "Eastern", "Evening", "Fair", "Flowing",
	"Foggy", "Fragrant", "Frosty", "Glacial", "Glowing", "Hazy", "Highland", "Icy",
	"Inland", "Leafy", "Lunar", "Lush", "Marine", "Misty", "Mossy", "Northern",
	"Polar", "Rainy", "Rocky", "Rugged", "Sandy", "Shaded", "Sheltered", "Shimmering",
	"Snowy", "Solar", "Southern", "Spring", "Starry", "Still", "Summer", "Sunny",
	"Tidal", "Twilit", "Warm", "Western", "Windy", "Wintry", "Wooded",
	// Texture, shape and finish.
	"Banded", "Beaded", "Braided", "Feathered", "Fluted", "Folded", "Glossy", "Gossamer",
	"Laced", "Layered", "Lined", "Marbled", "Matte", "Mottled", "Painted", "Pearly",
	"Polished", "Quilted", "Ridged", "Rounded", "Satin", "Silken", "Sleek", "Smooth",
	"Speckled", "Spotted", "Stippled", "Striped", "Tapered", "Textured", "Woven",
	// Temperament and pace.
	"Agile", "Alert", "Ample", "Balanced", "Bold", "Brave", "Calm", "Canny",
	"Capable", "Careful", "Casual", "Clever", "Composed", "Cozy", "Curious", "Daring",
	"Deft", "Direct", "Earnest", "Even", "Exact", "Fleet", "Focused", "Gentle",
	"Graceful", "Handy", "Hardy", "Humble", "Hushed", "Keen", "Kind", "Lively",
	"Lucky", "Measured", "Mellow", "Modest", "Neat", "Nimble", "Patient", "Peaceful",
	"Poised", "Precise", "Quick", "Quiet", "Radiant", "Ready", "Rested", "Robust",
	"Serene", "Settled", "Sharp", "Shrewd", "Silent", "Simple", "Sincere", "Smart",
	"Snug", "Solid", "Sound", "Spare", "Spry", "Steady", "Sturdy", "Subtle",
	"Sure", "Swift", "Tactful", "Tidy", "True", "Wise",
}

var nouns = [...]string{
	// Chess, landmarks and craft.
	"Bishop", "Board", "Castle", "Check", "Diagonal", "Endgame", "Gambit", "King",
	"Knight", "Opening", "Pawn", "Queen", "Rook", "Square", "Squire", "Tempo",
	"Arch", "Beacon", "Bridge", "Citadel", "Courtyard", "Gate", "Gazebo", "Hall",
	"Harbor", "Haven", "Lookout", "Mill", "Pavilion", "Pier", "Spire", "Tower",
	"Atlas", "Bell", "Canvas", "Compass", "Fiddle", "Flute", "Kiln", "Kite",
	"Lantern", "Loom", "Lyre", "Mosaic", "Quill", "Ribbon", "Sail", "Sketch",
	// Birds and other wildlife.
	"Albatross", "Bunting", "Canary", "Chickadee", "Crane", "Curlew", "Dove", "Eagle",
	"Egret", "Falcon", "Finch", "Gull", "Hawk", "Heron", "Hummingbird", "Jay",
	"Kestrel", "Kingfisher", "Lark", "Nuthatch", "Osprey", "Owl", "Parrot", "Petrel",
	"Plover", "Puffin", "Quail", "Raven", "Robin", "Sandpiper", "Skylark", "Sparrow",
	"Swan", "Tern", "Waxwing", "Wren",
	"Badger", "Bear", "Beaver", "Bison", "Bobcat", "Chamois", "Chipmunk", "Deer",
	"Dolphin", "Dormouse", "Elk", "Fox", "Gazelle", "Gecko", "Hare", "Ibex",
	"Koala", "Lemur", "Lynx", "Manatee", "Marten", "Moose", "Newt", "Orca",
	"Otter", "Panda", "Pika", "Porpoise", "Reindeer", "Salmon", "Seal", "Squirrel",
	"Tiger", "Trout", "Turtle", "Wallaby", "Whale", "Wolf", "Yak", "Zebra",
	// Trees, flowers and other plants.
	"Acorn", "Alder", "Aspen", "Birch", "Bluebell", "Bramble", "Cedar", "Clover",
	"Crocus", "Daisy", "Dogwood", "Elm", "Fern", "Fir", "Frond", "Grove",
	"Hazel", "Heather", "Holly", "Iris", "Jasmine", "Juniper", "Larch", "Laurel",
	"Linden", "Lotus", "Magnolia", "Maple", "Mulberry", "Oak", "Orchid", "Peony",
	"Petal", "Pine", "Poppy", "Reed", "Rowan", "Sequoia", "Spruce", "Thistle",
	"Tulip", "Violet", "Willow",
	// Land, water, sky and stone.
	"Brook", "Canyon", "Cliff", "Cove", "Creek", "Dale", "Dell", "Delta",
	"Dune", "Estuary", "Field", "Fjord", "Glacier", "Glen", "Grotto", "Gully",
	"Hill", "Hollow", "Inlet", "Islet", "Lagoon", "Lake", "Marsh", "Meadow",
	"Mesa", "Oasis", "Peak", "Pebble", "Pond", "Ravine", "Reef", "Ridge",
	"River", "Sandbar", "Shore", "Slope", "Stream", "Summit", "Tarn", "Trail",
	"Vale", "Waterfall",
	"Cloud", "Comet", "Dawn", "Drizzle", "Echo", "Equinox", "Flare", "Frost",
	"Glimmer", "Glint", "Gust", "Horizon", "Icicle", "Meteor", "Mist", "Moon",
	"Moonbeam", "Nebula", "Nova", "Orbit", "Rainbow", "Raindrop", "Ripple", "Shell",
	"Snowfall", "Solstice", "Star", "Starlight", "Sunbeam", "Sunrise", "Sunset", "Tide",
	"Twilight", "Wave", "Zephyr",
	"Agate", "Basalt", "Flint", "Granite", "Marble", "Quartz", "Topaz", "Zircon",
}

func alias() string {
	suffix := rand.IntN(99)
	if suffix >= 69 {
		suffix++
	}
	return fmt.Sprintf("%s%s%02d", adjectives[rand.IntN(len(adjectives))], nouns[rand.IntN(len(nouns))], suffix)
}
