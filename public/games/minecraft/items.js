/* 生存物品与合成配方。方块仍由 blocks.js 提供，这里只补充非方块物品。 */
(function (root) {
  'use strict';

  var ITEMS = [];
  var BY_KEY = {};

  function add(key, zh, opt) {
    opt = opt || {};
    if (BY_KEY[key]) return BY_KEY[key];
    var item = {
      id: 'item:' + key,
      key: key,
      en: opt.en || key.replace(/_/g, ' '),
      zh: zh,
      kind: opt.kind || 'resource',
      texture: opt.texture || ('assets/vanilla/items/' + key + '.png'),
      stack: opt.stack || 64,
      food: opt.food || 0,
      saturation: opt.saturation || 0,
      tool: opt.tool || null,
      tier: opt.tier || 0,
      speed: opt.speed || 1,
      damage: opt.damage || 1,
      durability: opt.durability || 0,
      color: opt.color || '#d8c8a0'
    };
    ITEMS.push(item);
    BY_KEY[key] = item;
    return item;
  }

  [
    ['stick', '木棍'], ['coal', '煤炭'], ['charcoal', '木炭'],
    ['raw_iron', '粗铁'], ['iron_ingot', '铁锭'],
    ['raw_copper', '粗铜'], ['copper_ingot', '铜锭'],
    ['raw_gold', '粗金'], ['gold_ingot', '金锭'],
    ['diamond', '钻石'], ['emerald', '绿宝石'], ['redstone', '红石'],
    ['lapis_lazuli', '青金石'], ['quartz', '下界石英'],
    ['flint', '燧石'], ['string', '线'], ['feather', '羽毛'],
    ['leather', '皮革'], ['bone', '骨头'], ['wheat', '小麦']
  ].forEach(function (entry) { add(entry[0], entry[1]); });

  [
    ['apple', '苹果', 4, 2.4],
    ['bread', '面包', 5, 6],
    ['raw_porkchop', '生猪肉', 3, 1.8],
    ['cooked_porkchop', '熟猪排', 8, 12.8],
    ['raw_beef', '生牛肉', 3, 1.8],
    ['cooked_beef', '牛排', 8, 12.8],
    ['raw_chicken', '生鸡肉', 2, 1.2],
    ['cooked_chicken', '熟鸡肉', 6, 9.6],
    ['mutton', '生羊肉', 2, 1.2],
    ['cooked_mutton', '熟羊肉', 6, 9.6],
    ['rotten_flesh', '腐肉', 4, 0.5]
  ].forEach(function (entry) {
    add(entry[0], entry[1], { kind: 'food', food: entry[2], saturation: entry[3] });
  });

  [
    ['wooden', '木', 1, 59, 2, 4],
    ['stone', '石', 2, 131, 3, 5],
    ['iron', '铁', 3, 250, 4, 6]
  ].forEach(function (tier) {
    add(tier[0] + '_pickaxe', tier[1] + '镐', {
      kind: 'tool', tool: 'pickaxe', tier: tier[2], durability: tier[3],
      damage: tier[4], speed: tier[2] === 1 ? 2 : tier[2] === 2 ? 4 : 6, stack: 1
    });
    add(tier[0] + '_axe', tier[1] + '斧', {
      kind: 'tool', tool: 'axe', tier: tier[2], durability: Math.round(tier[3] * 0.85),
      damage: tier[4] + 2, speed: tier[2] === 1 ? 3 : tier[2] === 2 ? 5 : 7, stack: 1
    });
    add(tier[0] + '_shovel', tier[1] + '锹', {
      kind: 'tool', tool: 'shovel', tier: tier[2], durability: tier[3],
      damage: tier[4] - 1, speed: tier[2] === 1 ? 3 : tier[2] === 2 ? 5 : 7, stack: 1
    });
    add(tier[0] + '_sword', tier[1] + '剑', {
      kind: 'tool', tool: 'sword', tier: tier[2], durability: tier[3],
      damage: tier[4] + 2, speed: 1.5, stack: 1
    });
  });

  function blockKeys(suffix) {
    return (root.MC_WOODS || []).map(function (wood) { return wood[0] + suffix; });
  }

  var PLANKS = blockKeys('_planks');
  var LOGS = blockKeys('_log');
  var RECIPES = [];

  LOGS.forEach(function (logKey, index) {
    RECIPES.push({
      id: logKey + '_to_planks',
      out: { key: PLANKS[index], count: 4 },
      ingredients: [{ any: [logKey], count: 1 }],
      shapeless: true
    });
  });

  RECIPES.push(
    {
      id: 'sticks', out: { key: 'stick', count: 4 },
      pattern: ['P', 'P'], key: { P: { any: PLANKS, count: 1 } }
    },
    {
      id: 'crafting_table', out: { key: 'crafting_table', count: 1 },
      pattern: ['PP', 'PP'], key: { P: { any: PLANKS, count: 1 } }
    },
    {
      id: 'furnace', out: { key: 'furnace', count: 1 },
      pattern: ['CCC', 'C C', 'CCC'], key: { C: { key: 'cobblestone', count: 1 } }, table: true
    },
    {
      id: 'chest', out: { key: 'chest', count: 1 },
      pattern: ['PPP', 'P P', 'PPP'], key: { P: { any: PLANKS, count: 1 } }, table: true
    },
    {
      id: 'torch', out: { key: 'torch', count: 4 },
      pattern: ['C', 'S'], key: {
        C: { any: ['coal', 'charcoal'], count: 1 }, S: { key: 'stick', count: 1 }
      }
    },
    {
      id: 'bread', out: { key: 'bread', count: 1 },
      pattern: ['WWW'], key: { W: { key: 'wheat', count: 1 } }
    },
    {
      id: 'ladder', out: { key: 'ladder', count: 3 },
      pattern: ['S S', 'SSS', 'S S'], key: { S: { key: 'stick', count: 1 } }, table: true
    },
    {
      id: 'wool', out: { key: 'wool_white', count: 1 },
      pattern: ['SS', 'SS'], key: { S: { key: 'string', count: 1 } }
    }
  );

  [
    ['wooden', 'oak_planks', 'P'],
    ['stone', 'cobblestone', 'C'],
    ['iron', 'iron_ingot', 'I']
  ].forEach(function (tier) {
    var material = tier[1];
    var symbol = tier[2];
    var prefix = tier[0];
    RECIPES.push(
      {
        id: prefix + '_pickaxe', out: { key: prefix + '_pickaxe', count: 1 },
        pattern: ['MMM', ' S ', ' S '],
        key: { M: { key: material, count: 1 }, S: { key: 'stick', count: 1 } }, table: true
      },
      {
        id: prefix + '_axe', out: { key: prefix + '_axe', count: 1 },
        pattern: ['MM', 'MS', ' S'],
        key: { M: { key: material, count: 1 }, S: { key: 'stick', count: 1 } }, table: true
      },
      {
        id: prefix + '_shovel', out: { key: prefix + '_shovel', count: 1 },
        pattern: ['M', 'S', 'S'],
        key: { M: { key: material, count: 1 }, S: { key: 'stick', count: 1 } }, table: true
      },
      {
        id: prefix + '_sword', out: { key: prefix + '_sword', count: 1 },
        pattern: ['M', 'M', 'S'],
        key: { M: { key: material, count: 1 }, S: { key: 'stick', count: 1 } }, table: true
      }
    );
  });

  function resolve(key) {
    return BY_KEY[key] || (root.MC_BLOCK_BY_KEY && root.MC_BLOCK_BY_KEY[key]) || null;
  }

  function ingredientMatches(ingredient, stack) {
    if (!stack) return false;
    var keys = ingredient.any || (ingredient.key ? [ingredient.key] : []);
    return keys.indexOf(stack.key) >= 0;
  }

  function recipeMatches(recipe, grid, width) {
    if (recipe.shapeless) {
      var needed = recipe.ingredients.map(function (ingredient) { return ingredient.count || 1; });
      for (var s = 0; s < grid.length; s++) {
        var stack = grid[s];
        if (!stack) continue;
        for (var i = 0; i < recipe.ingredients.length; i++) {
          if (needed[i] <= 0 || !ingredientMatches(recipe.ingredients[i], stack)) continue;
          needed[i] -= stack.count;
        }
      }
      return needed.every(function (count) { return count <= 0; });
    }

    var pattern = recipe.pattern;
    var rows = pattern.length;
    var cols = Math.max.apply(null, pattern.map(function (row) { return row.length; }));
    if (rows > width || cols > width) return false;

    /* 原版合成允许配方在网格内平移、左右镜像，不再强制摆放在左上角。 */
    var minX = width, minY = width, maxX = -1, maxY = -1;
    for (var gy = 0; gy < width; gy++) for (var gx = 0; gx < width; gx++) {
      if (!grid[gy * width + gx]) continue;
      if (gx < minX) minX = gx;
      if (gx > maxX) maxX = gx;
      if (gy < minY) minY = gy;
      if (gy > maxY) maxY = gy;
    }
    if (maxX < 0 || maxY - minY + 1 !== rows || maxX - minX + 1 !== cols) return false;

    function matches(mirror) {
      for (var y = 0; y < rows; y++) for (var x = 0; x < cols; x++) {
        var px = mirror ? cols - 1 - x : x;
        var symbol = pattern[y].charAt(px);
        var stack = grid[(minY + y) * width + minX + x];
        if (symbol === ' ') {
          if (stack) return false;
          continue;
        }
        var ingredient = recipe.key[symbol];
        if (!ingredient || !ingredientMatches(ingredient, stack)) return false;
      }
      return true;
    }
    return matches(false) || matches(true);
  }

  function consumeRecipe(recipe, grid, width) {
    if (recipe.shapeless) {
      var needed = recipe.ingredients.map(function (ingredient) { return ingredient.count || 1; });
      for (var s = 0; s < grid.length; s++) {
        var stack = grid[s];
        if (!stack) continue;
        for (var i = 0; i < recipe.ingredients.length; i++) {
          if (needed[i] <= 0 || !ingredientMatches(recipe.ingredients[i], stack)) continue;
          var take = Math.min(needed[i], stack.count);
          stack.count -= take;
          needed[i] -= take;
          if (!stack.count) grid[s] = null;
          if (needed[i] <= 0) break;
        }
      }
      return;
    }
    for (var i = 0; i < grid.length; i++) {
      if (!grid[i]) continue;
      grid[i].count--;
      if (grid[i].count <= 0) grid[i] = null;
    }
  }

  function findRecipe(grid, width, allowTable) {
    for (var i = 0; i < RECIPES.length; i++) {
      var recipe = RECIPES[i];
      if (recipe.table && !allowTable) continue;
      if (recipeMatches(recipe, grid, width)) return recipe;
    }
    return null;
  }

  root.MC_ITEMS = {
    ITEMS: ITEMS,
    BY_KEY: BY_KEY,
    RECIPES: RECIPES,
    resolve: resolve,
    findRecipe: findRecipe,
    consumeRecipe: consumeRecipe
  };
})(window);
